import asyncio
import json
import re
import time
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from watchfiles import watch

MOCKS_DIR = Path(__file__).parent / "mocks"
UI_DIR = Path(__file__).parent / "ui"

app = FastAPI(title="Mock Server")

_routes: list[dict[str, Any]] = []
_compiled: list[dict[str, Any]] = []

_request_log: deque[dict[str, Any]] = deque(maxlen=200)
_log_websockets: list[WebSocket] = []


def _compile_path(path: str) -> re.Pattern:
    pattern = re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", path)
    return re.compile(f"^{pattern}$")


def _condition_count(route: dict[str, Any]) -> int:
    when = route.get("when", {})
    return sum(len(when.get(k, {})) for k in ("path", "query", "headers", "body"))


def load_mocks() -> None:
    global _routes, _compiled
    routes: list[dict[str, Any]] = []
    for mock_file in sorted(MOCKS_DIR.glob("*.json")):
        with open(mock_file, "r", encoding="utf-8") as f:
            data = json.load(f)
        for route in data.get("routes", []):
            routes.append({**route, "_source": mock_file.name})

    compiled = []
    for route in routes:
        compiled.append({
            **route,
            "method": route["method"].upper(),
            "regex": _compile_path(route["path"]),
        })
    # Las reglas con más condiciones ("when") se evalúan primero, para que
    # un mock específico gane sobre uno genérico que comparta path/método.
    compiled.sort(key=_condition_count, reverse=True)
    _routes = routes
    _compiled = compiled
    print(f"[mock-server] mocks reloaded: {len(_routes)} rutas en {len(list(MOCKS_DIR.glob('*.json')))} archivos ({time.strftime('%H:%M:%S')})")


def _fill_params(value: Any, params: dict[str, str]) -> Any:
    if isinstance(value, str):
        for key, val in params.items():
            placeholder = "{" + key + "}"
            if value == placeholder:
                return val
            value = value.replace(placeholder, val)
        return value
    if isinstance(value, dict):
        return {k: _fill_params(v, params) for k, v in value.items()}
    if isinstance(value, list):
        return [_fill_params(v, params) for v in value]
    return value


def _get_nested(data: Any, dotted_key: str) -> Any:
    value = data
    for part in dotted_key.split("."):
        if isinstance(value, dict) and part in value:
            value = value[part]
        else:
            return None
    return value


def _value_matches(actual: Any, expected: Any) -> bool:
    if isinstance(expected, dict) and "op" in expected:
        op = expected["op"]
        if op == "exists":
            return actual is not None
        if op == "not_exists":
            return actual is None
        if op == "contains":
            return actual is not None and str(expected.get("value", "")) in str(actual)
        if op == "regex":
            return actual is not None and re.search(expected.get("value", ""), str(actual)) is not None
        return False
    if actual is None:
        return False
    return str(actual) == str(expected)


def _matches_when(route: dict[str, Any], request: Request, body: Any, path_params: dict[str, str]) -> bool:
    when = route.get("when")
    if not when:
        return True

    for key, expected in when.get("path", {}).items():
        if not _value_matches(path_params.get(key), expected):
            return False

    for key, expected in when.get("query", {}).items():
        if not _value_matches(request.query_params.get(key), expected):
            return False

    for key, expected in when.get("headers", {}).items():
        if not _value_matches(request.headers.get(key), expected):
            return False

    body_conditions = when.get("body", {})
    if body_conditions:
        if not isinstance(body, dict):
            return False
        for key, expected in body_conditions.items():
            if not _value_matches(_get_nested(body, key), expected):
                return False

    return True


def _find_matching_case(route: dict[str, Any], request: Request, body: Any, params: dict[str, str]) -> dict[str, Any] | None:
    for case in route.get("cases", []):
        fake_route = {"when": case.get("when", {})}
        if _matches_when(fake_route, request, body, params):
            return case
    return None


@app.on_event("startup")
async def startup() -> None:
    load_mocks()
    asyncio.create_task(_watch_mocks_file())


async def _watch_mocks_file() -> None:
    loop = asyncio.get_event_loop()

    def _run():
        for _ in watch(MOCKS_DIR):
            return True

    while True:
        changed = await loop.run_in_executor(None, _run)
        if changed:
            try:
                load_mocks()
            except Exception as exc:
                print(f"[mock-server] error al recargar mocks: {exc}")


@app.get("/_mocks")
async def list_mocks():
    return {"routes": _routes}


@app.post("/_reload")
async def manual_reload():
    load_mocks()
    return {"reloaded": True, "routes": len(_routes)}


def _safe_mock_filename(filename: str) -> Path:
    if "/" in filename or "\\" in filename or not filename.endswith(".json") or filename in ("", ".json"):
        raise HTTPException(400, "Nombre de archivo inválido, debe ser algo.json sin rutas")
    path = (MOCKS_DIR / filename).resolve()
    if path.parent != MOCKS_DIR.resolve():
        raise HTTPException(400, "Nombre de archivo inválido")
    return path


class MockFilePayload(BaseModel):
    routes: list[dict[str, Any]]


class NewMockFilePayload(BaseModel):
    filename: str
    routes: list[dict[str, Any]] = []


@app.get("/_ui")
async def ui_page():
    return FileResponse(UI_DIR / "index.html")


app.mount("/_ui/assets", StaticFiles(directory=UI_DIR), name="ui-assets")


@app.get("/_ui/api/files")
async def ui_list_files():
    files = []
    for mock_file in sorted(MOCKS_DIR.glob("*.json")):
        try:
            with open(mock_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            count = len(data.get("routes", []))
        except Exception:
            count = 0
        files.append({"filename": mock_file.name, "route_count": count})
    return {"files": files}


@app.get("/_ui/api/files/{filename}")
async def ui_get_file(filename: str):
    path = _safe_mock_filename(filename)
    if not path.exists():
        raise HTTPException(404, "Archivo no encontrado")
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    return data


@app.put("/_ui/api/files/{filename}")
async def ui_save_file(filename: str, payload: MockFilePayload):
    path = _safe_mock_filename(filename)
    if not path.exists():
        raise HTTPException(404, "Archivo no encontrado, usa POST para crearlo")
    for route in payload.routes:
        if "method" not in route or "path" not in route:
            raise HTTPException(400, "Cada ruta necesita 'method' y 'path'")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"routes": payload.routes}, f, indent=2, ensure_ascii=False)
    return {"saved": True}


@app.post("/_ui/api/files")
async def ui_create_file(payload: NewMockFilePayload):
    path = _safe_mock_filename(payload.filename)
    if path.exists():
        raise HTTPException(409, "Ese archivo ya existe")
    for route in payload.routes:
        if "method" not in route or "path" not in route:
            raise HTTPException(400, "Cada ruta necesita 'method' y 'path'")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"routes": payload.routes}, f, indent=2, ensure_ascii=False)
    return {"created": True}


@app.delete("/_ui/api/files/{filename}")
async def ui_delete_file(filename: str):
    path = _safe_mock_filename(filename)
    if not path.exists():
        raise HTTPException(404, "Archivo no encontrado")
    path.unlink()
    return {"deleted": True}


@app.get("/_ui/api/logs")
async def ui_get_logs():
    return {"logs": list(_request_log)}


@app.websocket("/_ui/ws/logs")
async def ui_logs_ws(websocket: WebSocket):
    await websocket.accept()
    _log_websockets.append(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        if websocket in _log_websockets:
            _log_websockets.remove(websocket)


async def _broadcast_log(entry: dict[str, Any]) -> None:
    _request_log.append(entry)
    dead = []
    for ws in _log_websockets:
        try:
            await ws.send_json(entry)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _log_websockets.remove(ws)


@app.api_route("/{full_path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def catch_all(full_path: str, request: Request):
    request_path = "/" + full_path
    method = request.method.upper()

    try:
        request_body = await request.json()
    except Exception:
        request_body = None

    for route in _compiled:
        if route["method"] != method:
            continue
        match = route["regex"].match(request_path)
        if not match:
            continue
        params = match.groupdict()
        if not _matches_when(route, request, request_body, params):
            continue

        case = _find_matching_case(route, request, request_body, params)
        if case is not None:
            status = case.get("status", route.get("status", 200))
            delay_ms = case.get("delay_ms", route.get("delay_ms", 0))
            response_headers = case.get("response_headers", route.get("response_headers", {}))
            response_value = case.get("response", route.get("response"))
        elif "response" in route:
            status = route.get("status", 200)
            delay_ms = route.get("delay_ms", 0)
            response_headers = route.get("response_headers", {})
            response_value = route.get("response")
        else:
            # Hay "cases" pero ninguno coincidió y no hay "response" base
            # de respaldo: esta regla no aplica, probamos la siguiente.
            continue

        if delay_ms:
            await asyncio.sleep(delay_ms / 1000)
        response_body = _fill_params(response_value, params)
        await _broadcast_log({
            "time": time.strftime("%H:%M:%S"),
            "method": method,
            "path": request_path,
            "status": status,
            "matched": True,
            "source": route.get("_source"),
            "rule_path": route.get("path"),
        })
        return JSONResponse(
            content=response_body,
            status_code=status,
            headers=response_headers or None,
        )

    await _broadcast_log({
        "time": time.strftime("%H:%M:%S"),
        "method": method,
        "path": request_path,
        "status": 404,
        "matched": False,
        "source": None,
        "rule_path": None,
    })
    return JSONResponse(
        content={"error": "mock no encontrado", "method": method, "path": request_path},
        status_code=404,
    )
