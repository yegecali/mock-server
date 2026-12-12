# Mock Server (FastAPI)

Servidor de mocks cuyas rutas se definen en archivos JSON dentro de la
carpeta `mocks/`. Cada vez que guardas cualquiera de esos archivos, el
servidor detecta el cambio y recarga todas las rutas automáticamente,
sin reiniciar el proceso.

## Organización de `mocks/`

En vez de un único `mocks.json` gigante, las rutas se dividen en varios
archivos dentro de `mocks/`, agrupados por recurso o dominio. El
servidor carga **todos** los `.json` que encuentre ahí y los combina:

```
mocks/
  users.json      # /users, /users/{id}
  products.json    # /product/{productId}/details
  orders.json      # /orders/{orderId}/pay
  misc.json        # /health, /ping, utilidades varias
```

Reglas prácticas para mantenerlo ordenado a medida que crece:

- Un archivo por recurso/dominio (`users.json`, `orders.json`, etc.),
  no por endpoint individual — si no, terminás con decenas de archivos
  diminutos.
- Si un recurso crece mucho (muchos `cases`, muchas variantes de error),
  recién ahí dividilo más fino (`users.json` → `users_read.json` +
  `users_write.json`), no antes.
- El nombre del archivo no afecta el comportamiento (no hace falta
  registrar nada en `main.py`): basta con crear el `.json` dentro de
  `mocks/` y seguir el mismo formato `{ "routes": [...] }`.
- Podés borrar o renombrar un archivo y el servidor lo detecta solo en
  el siguiente reload (automático al guardar, o manual con
  `POST /_reload`).

## Instalación

Crea un entorno virtual (recomendado, para no mezclar estas
dependencias con otros proyectos) y luego instala los paquetes:

**PowerShell (Windows):**
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

**Git Bash / Linux / Mac:**
```bash
python -m venv .venv
source .venv/Scripts/activate   # Git Bash en Windows
# source .venv/bin/activate     # Linux / Mac
pip install -r requirements.txt
```

> Si PowerShell bloquea la activación por políticas de ejecución,
> corré una vez: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

Cada vez que abras una terminal nueva para trabajar en el proyecto,
tenés que volver a activar el entorno (`.\.venv\Scripts\Activate.ps1`
o `source .venv/Scripts/activate`) antes de correr `uvicorn`. Vas a
ver `(.venv)` al inicio de la línea de comandos cuando esté activo.

## Ejecutar

```bash
uvicorn main:app --reload-exclude mocks --host 0.0.0.0 --port 8000
```

> Nota: se usa `--reload-exclude mocks` para que uvicorn no reinicie
> todo el proceso al tocar algún JSON dentro de esa carpeta; el propio
> servidor ya la observa y recarga solo las rutas mock. Si quieres que
> uvicorn también recargue al cambiar `main.py`, agrega `--reload`.

Ejemplo completo con recarga de código incluida:

```bash
uvicorn main:app --reload --reload-exclude mocks --port 8000
```

## Formato de cada archivo en `mocks/`

```json
{
  "routes": [
    {
      "method": "GET",
      "path": "/users/{id}",
      "status": 200,
      "delay_ms": 0,
      "response": { "id": "{id}", "name": "Ana" },
      "response_headers": { "X-Custom": "valor" }
    }
  ]
}
```

- `method`: GET, POST, PUT, PATCH o DELETE.
- `path`: soporta parámetros con `{nombre}`.
- `status`: código HTTP de respuesta.
- `delay_ms` (opcional): retraso simulado en milisegundos.
- `response`: cuerpo JSON. Puedes usar `{nombre}` dentro del response
  para que se reemplace con el valor del parámetro recibido en la URL.
- `response_headers` (opcional): headers extra en la respuesta.
- `when` (opcional): condiciones para activar este mock en particular.
  Si varias reglas comparten `method` + `path`, gana la primera que
  cumpla todas sus condiciones; las reglas con más condiciones se
  evalúan antes que las genéricas, así que puedes dejar una regla sin
  `when` como "fallback" al final.

### Condiciones `when`

```json
{
  "method": "POST",
  "path": "/users",
  "when": {
    "query": { "role": "admin" },
    "headers": { "x-api-key": "secreta123" },
    "body": { "status": "active", "address.city": "Lima" }
  },
  "status": 201,
  "response": { "message": "usuario admin activo creado" }
}
```

- `when.path`: compara contra los parámetros capturados en el `path`
  (los `{nombre}` de la ruta), por ejemplo un `productId` específico
  en `/product/{productId}/details`.
- `when.query`: compara contra los query params de la URL (`?role=admin`).
- `when.headers`: compara contra las cabeceras de la request (no
  distingue mayúsculas/minúsculas, como HTTP).
- `when.body`: compara contra el JSON del body. Soporta claves anidadas
  con notación de punto, por ejemplo `"address.city"`.

Cada condición puede ser:
- Un valor literal (`"admin"`): compara como texto exacto.
- Un objeto con operador:
  - `{ "op": "exists" }` / `{ "op": "not_exists" }`
  - `{ "op": "contains", "value": "abc" }`
  - `{ "op": "regex", "value": "^abc.*$" }`

Ejemplo completo en `mocks.json`: `/users` con `?role=admin` devuelve un
listado distinto que `/users` sin ese query param; `/users/{id}` con el
header `x-api-key: secreta123` devuelve un detalle "privilegiado"; y
`POST /users` con `"status": "active"` en el body responde distinto que
sin ese campo.

### Varias variantes de un mismo endpoint: `cases`

Cuando varias respuestas comparten `method`, `path` y en general `status`
o `delay_ms`, y solo cambia una condición puntual (por ejemplo el valor
de un `productId`), usar una regla por variante es repetitivo. `cases`
permite declarar la parte común una sola vez y listar solo lo que
cambia:

```json
{
  "method": "GET",
  "path": "/product/{productId}/details",
  "status": 200,
  "delay_ms": 0,
  "cases": [
    {
      "when": { "path": { "productId": "a1b2c3d4-0000-0000-0000-000000000000" } },
      "response": { "id": "{productId}", "name": "Producto agotado", "stock": 0 }
    },
    {
      "when": { "path": { "productId": "c3d4e5f6-0000-0000-0000-000000000000" } },
      "status": 500,
      "response": { "error": "error simulado al consultar este producto" }
    }x
  ],
  "response": { "id": "{productId}", "name": "Producto genérico", "stock": 42 }
}
```

- Cada `case` tiene su propio `when` (acepta `path`, `query`, `headers`,
  `body`, igual que a nivel de regla).
- Se evalúan en orden; gana el primer `case` cuyo `when` coincida.
- Un `case` puede sobreescribir `status`, `delay_ms`, `response_headers`
  y `response`; lo que no declare, lo toma de la regla raíz.
- El `response`/`status` de nivel raíz actúa como *fallback* si ningún
  `case` coincide. Si no pones `response` en la raíz y ningún `case`
  coincide, el servidor sigue buscando otra regla (o responde 404 si
  no hay ninguna más).
- Si no hay nada en común entre las variantes (distinto `method`,
  distinto header base, etc.), no vale la pena usar `cases`: es más
  simple declarar reglas independientes como las de `/users/{id}`.

## UI web (editor + logs en vivo)

Abrí **http://localhost:8000/_ui** en el navegador para:

- **Pestaña Mocks**: lista de archivos de `mocks/` a la izquierda. Al
  seleccionar uno, se abre un editor JSON con sus rutas, badges por
  método/path, y botones para:
  - **+ Agregar ruta**: inserta una ruta plantilla en el JSON para
    completarla.
  - **Guardar**: valida el JSON y escribe el archivo (dispara el
    live-reload normal, no hace falta reiniciar nada).
  - **Eliminar archivo**: borra el archivo completo de `mocks/`.
  - **+ Nuevo archivo**: crea un `.json` vacío (`{"routes":[]}`) en
    `mocks/` con el nombre que indiques.
- **Pestaña Logs**: tabla en vivo (por WebSocket) de cada request que
  llega al servidor, con hora, método, path, status y qué mock/archivo
  respondió (o "sin match" si fue 404).

La UI edita directamente los archivos en disco; no hay una capa de
base de datos intermedia, así que lo que ves en `mocks/*.json` es
siempre la fuente de verdad, edites desde la UI o a mano.

## Endpoints útiles

- `GET /_mocks`: lista las rutas mock actualmente cargadas, incluyendo
  `_source` (de qué archivo dentro de `mocks/` viene cada una).
- `POST /_reload`: fuerza una recarga manual de todos los JSON.
- `GET /_ui`: la UI web descrita arriba.
- `GET /_ui/api/files`: lista de archivos de `mocks/` con su cantidad
  de rutas.
- `GET /_ui/api/files/{filename}`: contenido crudo de un archivo.
- `POST /_ui/api/files`: crea un archivo nuevo (`{filename, routes}`).
- `PUT /_ui/api/files/{filename}`: reemplaza las rutas de un archivo
  existente (`{routes}`).
- `DELETE /_ui/api/files/{filename}`: borra un archivo.
- `GET /_ui/api/logs`: últimas 200 entradas del log de requests.
- `WS /_ui/ws/logs`: stream en vivo de cada request nueva (lo usa la UI).

## Live reload del JSON

El servidor usa `watchfiles` para vigilar la carpeta `mocks/` completa
en segundo plano. Edita y guarda cualquier archivo dentro de ella (o
agrega/borra uno), y verás en consola:

```
[mock-server] mocks reloaded: N rutas en M archivos (HH:MM:SS)
```

Las siguientes peticiones usarán automáticamente las rutas actualizadas,
sin necesidad de reiniciar el servidor.
