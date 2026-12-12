import { Drawer } from "/_ui/assets/bootstrap/js/bootstrap.bundle.min.js";

const API = "/_ui/api";
let currentFile = null;

// ---------- Tabs ----------
const tabEditor = document.getElementById("tabEditor");
const tabLogs = document.getElementById("tabLogs");
const viewEditor = document.getElementById("viewEditor");
const viewLogs = document.getElementById("viewLogs");

function showEditorView() {
  tabEditor.classList.add("active");
  tabLogs.classList.remove("active");
  viewEditor.classList.remove("d-none");
  viewEditor.classList.add("d-flex");
  viewLogs.classList.add("d-none");
  viewLogs.classList.remove("d-flex");
}

function showLogsView() {
  tabLogs.classList.add("active");
  tabEditor.classList.remove("active");
  viewLogs.classList.remove("d-none");
  viewLogs.classList.add("d-flex");
  viewEditor.classList.add("d-none");
  viewEditor.classList.remove("d-flex");
}

tabEditor.onclick = showEditorView;
tabLogs.onclick = showLogsView;

// ---------- File list ----------
async function loadFileList() {
  const res = await fetch(`${API}/files`);
  const data = await res.json();
  const container = document.getElementById("fileList");
  container.innerHTML = "";
  data.files.forEach(f => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-group-item list-group-item-action d-flex justify-content-between align-items-center" + (f.filename === currentFile ? " active" : "");
    btn.innerHTML = `<span>${f.filename}</span><span class="badge text-bg-secondary">${f.route_count}</span>`;
    btn.onclick = () => openFile(f.filename);
    container.appendChild(btn);
  });
}

async function openFile(filename) {
  currentFile = filename;
  const res = await fetch(`${API}/files/${encodeURIComponent(filename)}`);
  if (!res.ok) { alert("No se pudo abrir el archivo"); return; }
  const data = await res.json();
  document.getElementById("emptyState").classList.add("d-none");
  const editorContent = document.getElementById("editorContent");
  editorContent.classList.remove("d-none");
  editorContent.classList.add("d-flex");
  document.getElementById("currentFilename").textContent = filename;
  document.getElementById("jsonEditor").value = JSON.stringify(data.routes, null, 2);
  document.getElementById("errorBox").classList.add("d-none");
  renderRouteChips(data.routes);
  loadFileList();
}

function renderRouteChips(routes) {
  const container = document.getElementById("routeChips");
  container.innerHTML = "";
  routes.forEach(r => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "btn btn-outline-secondary btn-sm font-monospace route-chip";
    chip.title = "Clic para probar este mock";
    const badge = `<span class="badge method-badge method-${r.method}">${r.method}</span>`;
    const extras = [];
    if (r.when) extras.push("when");
    if (r.cases) extras.push(`${r.cases.length} cases`);
    chip.innerHTML = `${badge}${r.path}${extras.length ? ' <span class="text-body-secondary">(' + extras.join(', ') + ')</span>' : ''} <span class="text-primary">▶</span>`;
    chip.onclick = () => openTester(r);
    container.appendChild(chip);
  });
}

// ---------- Tester panel (Bootstrap 6 Drawer) ----------
const testerOverlayEl = document.getElementById("testerOverlay");
const testerDrawer = new Drawer(testerOverlayEl);

function openTester(route) {
  document.getElementById("testerMethod").value = route.method;
  document.getElementById("testerPath").value = route.path;

  const queryHints = route.when && route.when.query ? Object.entries(route.when.query).map(([k, v]) => `${k}=${typeof v === "object" ? "" : v}`).join("\n") : "";
  document.getElementById("testerQuery").value = queryHints;

  const headerHints = route.when && route.when.headers ? Object.entries(route.when.headers).map(([k, v]) => `${k}: ${typeof v === "object" ? "" : v}`).join("\n") : "";
  document.getElementById("testerHeaders").value = headerHints;

  let bodyHint = "";
  if (route.when && route.when.body) {
    const obj = {};
    Object.entries(route.when.body).forEach(([k, v]) => { if (typeof v !== "object") obj[k] = v; });
    if (Object.keys(obj).length) bodyHint = JSON.stringify(obj, null, 2);
  }
  document.getElementById("testerBody").value = bodyHint;

  document.getElementById("testerResult").classList.add("d-none");
  testerDrawer.show();
}

document.getElementById("testerCloseBtn").onclick = () => testerDrawer.hide();

document.getElementById("testerSendBtn").onclick = async () => {
  const method = document.getElementById("testerMethod").value;
  let path = document.getElementById("testerPath").value.trim();
  const queryLines = document.getElementById("testerQuery").value.split("\n").map(l => l.trim()).filter(Boolean);
  const headerLines = document.getElementById("testerHeaders").value.split("\n").map(l => l.trim()).filter(Boolean);
  const bodyText = document.getElementById("testerBody").value.trim();

  if (/\{[^}]+\}/.test(path)) {
    alert("Reemplaza los {param} del path por un valor real, por ejemplo /users/{id} -> /users/5");
    return;
  }

  const params = new URLSearchParams();
  queryLines.forEach(line => {
    const idx = line.indexOf("=");
    if (idx > -1) params.append(line.slice(0, idx), line.slice(idx + 1));
  });
  const qs = params.toString();
  const url = path + (qs ? `?${qs}` : "");

  const headers = {};
  headerLines.forEach(line => {
    const idx = line.indexOf(":");
    if (idx > -1) headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  });

  const opts = { method, headers };
  if (["POST", "PUT", "PATCH"].includes(method) && bodyText) {
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
    opts.body = bodyText;
  }

  const resultBox = document.getElementById("testerResult");
  const statusEl = document.getElementById("testerResultStatus");
  const timeEl = document.getElementById("testerResultTime");
  const bodyEl = document.getElementById("testerResultBody");

  const start = performance.now();
  try {
    const res = await fetch(url, opts);
    const elapsed = Math.round(performance.now() - start);
    const text = await res.text();
    let pretty = text;
    try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
    statusEl.textContent = res.status;
    statusEl.className = "fw-bold " + (res.status < 400 ? "text-success" : "text-danger");
    timeEl.textContent = `${elapsed} ms`;
    bodyEl.textContent = pretty;
    resultBox.classList.remove("d-none");
  } catch (e) {
    statusEl.textContent = "error de red";
    statusEl.className = "fw-bold text-danger";
    timeEl.textContent = "";
    bodyEl.textContent = e.message;
    resultBox.classList.remove("d-none");
  }
};

document.getElementById("newFileBtn").onclick = async () => {
  const name = prompt("Nombre del archivo (ej: payments.json):");
  if (!name) return;
  const filename = name.endsWith(".json") ? name : name + ".json";
  const res = await fetch(`${API}/files`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, routes: [] }),
  });
  if (!res.ok) { const err = await res.json(); alert(err.detail || "Error al crear"); return; }
  await loadFileList();
  openFile(filename);
};

document.getElementById("addRouteBtn").onclick = () => {
  const ta = document.getElementById("jsonEditor");
  let routes;
  try { routes = JSON.parse(ta.value); } catch (e) { alert("El JSON actual tiene errores, corrígelo antes de agregar una ruta"); return; }
  routes.push({
    method: "GET",
    path: "/nueva-ruta",
    status: 200,
    delay_ms: 0,
    response: { ok: true }
  });
  ta.value = JSON.stringify(routes, null, 2);
  renderRouteChips(routes);
};

document.getElementById("saveBtn").onclick = async () => {
  const ta = document.getElementById("jsonEditor");
  const errorBox = document.getElementById("errorBox");
  let routes;
  try { routes = JSON.parse(ta.value); } catch (e) { errorBox.classList.remove("d-none"); errorBox.textContent = "JSON inválido: " + e.message; return; }
  const res = await fetch(`${API}/files/${encodeURIComponent(currentFile)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ routes }),
  });
  if (!res.ok) {
    const err = await res.json();
    errorBox.classList.remove("d-none");
    errorBox.textContent = err.detail || "Error al guardar";
    return;
  }
  errorBox.classList.add("d-none");
  renderRouteChips(routes);
  loadFileList();
};

document.getElementById("deleteFileBtn").onclick = async () => {
  if (!currentFile || !confirm(`¿Eliminar ${currentFile}? Esta acción no se puede deshacer.`)) return;
  await fetch(`${API}/files/${encodeURIComponent(currentFile)}`, { method: "DELETE" });
  currentFile = null;
  document.getElementById("emptyState").classList.remove("d-none");
  const editorContent = document.getElementById("editorContent");
  editorContent.classList.add("d-none");
  editorContent.classList.remove("d-flex");
  loadFileList();
};

// ---------- Logs ----------
const logsBody = document.getElementById("logsBody");

function addLogRow(entry, prepend) {
  const tr = document.createElement("tr");
  const statusClass = entry.status < 400 ? "text-success fw-bold" : "text-danger fw-bold";
  const mockInfo = entry.matched ? `${entry.source || "?"} (${entry.rule_path || ""})` : "— sin match —";
  tr.innerHTML = `
    <td>${entry.time}</td>
    <td><span class="badge method-badge method-${entry.method}">${entry.method}</span></td>
    <td>${entry.path}</td>
    <td class="${statusClass}">${entry.status}</td>
    <td>${mockInfo}</td>
  `;
  if (prepend) logsBody.prepend(tr); else logsBody.appendChild(tr);
}

async function loadInitialLogs() {
  const res = await fetch(`${API}/logs`);
  const data = await res.json();
  data.logs.slice().reverse().forEach(entry => addLogRow(entry, false));
}

function connectLogsWs() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/_ui/ws/logs`);
  ws.onmessage = (ev) => {
    const entry = JSON.parse(ev.data);
    addLogRow(entry, true);
  };
  ws.onclose = () => setTimeout(connectLogsWs, 2000);
}

document.getElementById("clearLogsBtn").onclick = () => { logsBody.innerHTML = ""; };

// ---------- Init ----------
loadFileList();
loadInitialLogs();
connectLogsWs();
