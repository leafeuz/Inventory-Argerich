const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwa2HiiSrn2uE8Ic9Jz_MTpnEqG-FgwTyBkcMEomWSC1vCfPBahiH01F4tWP-GWD5Mutw/exec";

const LIST_CACHE_KEY = "argerich_products_v2";
const LIST_CACHE_TS = "argerich_products_ts_v2";
const LIST_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const USERS = ["Andrea", "Sebas", "Marina", "Roberto"];
const LOCATIONS = ["Heladera", "Alacena", "Depósito Central"];

const ICON = {
  idle: '<rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"></rect><line x1="9" y1="3" x2="9" y2="21" stroke="currentColor" stroke-width="1.8"></line>',
  clock: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path d="M12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path>',
  check: '<path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path>',
  error: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path d="M12 7v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path><circle cx="12" cy="16.5" r="1" fill="currentColor"></circle>',
  camera: '<svg class="svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>',
  stop: '<svg class="svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"></path></svg>',
  loading: '<svg class="svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.34-9.57l-3 3"></path></svg>'
};

const state = {
  html5QrCode: null,
  currentId: "",
  qty: 1,
  mode: "take",
  unidad: "",
  scanLock: false,
  productCache: [],
  audioCtx: null
};

const $ = (id) => document.getElementById(id);

function initAudio() {
  if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.audioCtx.state === "suspended") state.audioCtx.resume();
}

function playSound(type) {
  if (!state.audioCtx) return;
  const osc = state.audioCtx.createOscillator();
  const gain = state.audioCtx.createGain();
  osc.connect(gain);
  gain.connect(state.audioCtx.destination);
  osc.type = "sine";
  osc.frequency.setValueAtTime(type === "success" ? 1046.5 : 880, state.audioCtx.currentTime);
  gain.gain.setValueAtTime(0.12, state.audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, state.audioCtx.currentTime + (type === "success" ? 0.3 : 0.1));
  osc.start(state.audioCtx.currentTime);
  osc.stop(state.audioCtx.currentTime + (type === "success" ? 0.3 : 0.1));
}

function triggerHaptic() {
  if (navigator.vibrate) navigator.vibrate(20);
}

function getSavedToken() {
  return localStorage.getItem("argerich_api_token") || "";
}

function cargarMemoria() {
  const savedUser = localStorage.getItem("argerich_user");
  const savedLoc = localStorage.getItem("argerich_loc");
  if (USERS.includes(savedUser)) $("sel-user").value = savedUser;
  if (LOCATIONS.includes(savedLoc)) $("sel-loc").value = savedLoc;
}

function guardarMemoria() {
  localStorage.setItem("argerich_user", $("sel-user").value);
  localStorage.setItem("argerich_loc", $("sel-loc").value);
}

function setOverlay(mode, text, iconMarkup = ICON.idle, tone = "muted") {
  const overlay = $("reader-overlay");
  const icon = $("icon-overlay");
  const txt = $("overlay-text");
  const dot = $("dot-status");
  const dotTxt = $("txt-status");

  if (mode === "hide") {
    overlay.classList.add("overlay-hidden");
    dot.classList.add("active");
    dotTxt.innerText = "Buscando";
    dotTxt.style.color = "var(--danger)";
    return;
  }

  overlay.classList.remove("overlay-hidden");
  icon.innerHTML = iconMarkup;
  txt.innerText = text;
  txt.style.color = tone === "danger" || tone === "success" ? "var(--text)" : "var(--subtext)";
  icon.style.color = tone === "success" ? "var(--success)" : tone === "danger" ? "var(--danger)" : "var(--subtext)";
  dot.classList.remove("active");
  dotTxt.innerText = "Inactivo";
  dotTxt.style.color = "var(--subtext)";
}

function lockForm(isLocked) {
  $("panel-datos").classList.toggle("locked", isLocked);
}

function setStartButtonIdle() {
  const btn = $("btn-start");
  btn.classList.remove("btn-secondary");
  btn.classList.add("btn-primary");
  btn.disabled = false;
  btn.innerHTML = `${ICON.camera} ACTIVAR LECTOR`;
}

function setStartButtonStop() {
  const btn = $("btn-start");
  btn.classList.remove("btn-primary");
  btn.classList.add("btn-secondary");
  btn.disabled = false;
  btn.innerHTML = `${ICON.stop} DETENER CÁMARA`;
}

function resetProductPanel() {
  state.currentId = "";
  state.qty = 1;
  state.mode = "take";
  state.unidad = "";
  $("txt-prod").innerText = "---";
  $("txt-stock").innerText = "ESCANEE O BUSQUE UN INSUMO";
  $("txt-qty").innerText = "1";
  $("inp-search").value = "";
  setMode("take");
}

async function apagarCamara() {
  state.scanLock = false;
  if (state.html5QrCode) {
    try { await state.html5QrCode.stop(); } catch (e) {}
    try { await state.html5QrCode.clear(); } catch (e) {}
    state.html5QrCode = null;
  }
  const reader = $("reader");
  reader.innerHTML = "";
  reader.style.display = "none";
}

async function startScannerRobusto() {
  const config = { fps: 15, qrbox: { width: 250, height: 250 } };
  try {
    await state.html5QrCode.start({ facingMode: "environment" }, config, onScan);
    return;
  } catch (firstError) {
    const cams = await Html5Qrcode.getCameras();
    if (!cams || !cams.length) throw firstError;
    const back = cams.find((cam) => /back|rear|environment/i.test(cam.label)) || cams[0];
    await state.html5QrCode.start(back.id, config, onScan);
  }
}

async function iniciarCamara() {
  if (typeof Html5Qrcode === "undefined") {
    setOverlay("show", "No se pudo cargar el lector QR. Revise la conexión.", ICON.error, "danger");
    return;
  }

  initAudio();
  $("inp-search").blur();
  const btn = $("btn-start");
  btn.disabled = true;
  btn.innerHTML = `${ICON.loading} INICIANDO LENTE...`;
  lockForm(true);
  await apagarCamara();
  setOverlay("show", "Abriendo cámara...", ICON.clock);

  $("reader").style.display = "block";
  state.html5QrCode = new Html5Qrcode("reader");

  try {
    await startScannerRobusto();
    setOverlay("hide");
    setStartButtonStop();
  } catch (err) {
    setOverlay("show", "No se pudo abrir la cámara. Revise permisos.", ICON.error, "danger");
    await apagarCamara();
    setStartButtonIdle();
  }
}

async function onScan(decodedText) {
  if (state.scanLock) return;
  state.scanLock = true;
  triggerHaptic();
  playSound("scan");
  await apagarCamara();
  setOverlay("show", "Buscando producto...", ICON.clock);
  await procesarBusqueda(decodedText);
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("El servidor no devolvió una respuesta válida.");
  }
  if (!response.ok) {
    throw new Error(payload.message || payload.error || `Error HTTP ${response.status}`);
  }
  return payload;
}

function requireSuccess(payload, fallbackMessage, options = {}) {
  if (options.allowLegacyStockResponse && payload && payload.status === undefined && payload.stock !== undefined) {
    return payload;
  }
  if (!payload || payload.status !== "success") {
    throw new Error(payload?.message || payload?.error || fallbackMessage);
  }
  return payload;
}

async function buscarProducto(id) {
  const url = `${SCRIPT_URL}?id=${encodeURIComponent(id)}&token=${encodeURIComponent(getSavedToken())}`;
  return requireSuccess(await requestJson(url), "El insumo no existe en el inventario.");
}

async function guardarMovimiento(data) {
  return requireSuccess(await requestJson(SCRIPT_URL, {
    method: "POST",
    body: JSON.stringify({ ...data, token: getSavedToken() }),
    headers: { "Content-Type": "text/plain;charset=utf-8" }
  }), "No se pudo guardar el movimiento.", { allowLegacyStockResponse: true });
}

async function listarProductos() {
  const url = `${SCRIPT_URL}?list=1&token=${encodeURIComponent(getSavedToken())}`;
  return requireSuccess(await requestJson(url), "No se pudo cargar la lista de productos.");
}

async function procesarBusqueda(id) {
  try {
    const res = await buscarProducto(id);
    state.currentId = id;
    state.qty = 1;
    state.unidad = res.unidad || "";
    $("txt-prod").innerText = res.producto || id;
    $("txt-stock").innerText = `STOCK DISPONIBLE: ${res.stock}${state.unidad ? ` ${state.unidad}` : ""}`;
    $("txt-qty").innerText = state.qty;
    setMode("take");
    setOverlay("show", "Listo para operar.", ICON.check, "success");
    lockForm(false);
    setStartButtonIdle();
  } catch (error) {
    setOverlay("show", error.message || "Error de conexión.", ICON.error, "danger");
    lockForm(true);
    resetProductPanel();
    setStartButtonIdle();
  } finally {
    state.scanLock = false;
  }
}

function chgQty(n) {
  triggerHaptic();
  state.qty = Math.max(1, state.qty + n);
  $("txt-qty").innerText = state.qty;
}

function setMode(mode) {
  triggerHaptic();
  state.mode = mode;
  $("tgl-take").classList.toggle("active", mode === "take");
  $("tgl-add").classList.toggle("active", mode === "add");
}

function buildMovementPayload() {
  const user = $("sel-user").value;
  const acopio = $("sel-loc").value;
  if (!state.currentId) throw new Error("Primero seleccione un insumo.");
  if (!["take", "add"].includes(state.mode)) throw new Error("Movimiento inválido.");
  if (!Number.isInteger(state.qty) || state.qty < 1) throw new Error("Cantidad inválida.");
  if (!USERS.includes(user)) throw new Error("Responsable inválido.");
  if (!LOCATIONS.includes(acopio)) throw new Error("Ubicación inválida.");
  return { id: state.currentId, action: state.mode, qty: state.qty, user, acopio };
}

async function doSave() {
  let data;
  try {
    data = buildMovementPayload();
  } catch (error) {
    setOverlay("show", error.message, ICON.error, "danger");
    return;
  }

  guardarMemoria();
  lockForm(true);
  $("view-loading").style.display = "flex";
  const btnSave = $("btn-save");
  const originalText = btnSave.innerHTML;
  btnSave.disabled = true;
  btnSave.innerHTML = "GUARDANDO...";

  try {
    const res = await guardarMovimiento(data);
    triggerHaptic();
    playSound("success");
    const final = (res.stock ?? "?") + (state.unidad ? ` ${state.unidad}` : "");
    setOverlay("show", `Registro exitoso. Stock final: ${final}`, ICON.check, "success");
    resetProductPanel();
    setStartButtonIdle();
  } catch (error) {
    setOverlay("show", error.message || "Error de conexión al guardar.", ICON.error, "danger");
    lockForm(false);
  } finally {
    $("view-loading").style.display = "none";
    btnSave.disabled = false;
    btnSave.innerHTML = originalText;
  }
}

async function resetTablero() {
  await apagarCamara();
  lockForm(true);
  resetProductPanel();
  setOverlay("show", "A la espera de activación", ICON.idle);
  setStartButtonIdle();
  state.scanLock = false;
}

async function cargarListaProductos(force = false) {
  const now = Date.now();
  const ts = Number(localStorage.getItem(LIST_CACHE_TS) || 0);
  if (!force && ts && now - ts < LIST_CACHE_TTL_MS) {
    const cached = localStorage.getItem(LIST_CACHE_KEY);
    if (cached) {
      try {
        state.productCache = JSON.parse(cached);
        return;
      } catch (error) {}
    }
  }

  try {
    const res = await listarProductos();
    if (Array.isArray(res.ids)) {
      state.productCache = res.ids;
      localStorage.setItem(LIST_CACHE_KEY, JSON.stringify(res.ids));
      localStorage.setItem(LIST_CACHE_TS, String(now));
    }
  } catch (error) {
    setOverlay("show", error.message || "No se pudo cargar la lista de productos.", ICON.error, "danger");
  }
}

function renderAutocomplete(query) {
  const searchResults = $("search-results");
  searchResults.innerHTML = "";
  const q = query.toLowerCase().trim();
  let filtered = state.productCache;
  if (q) filtered = state.productCache.filter((p) => p.toLowerCase().includes(q));
  filtered = filtered.slice(0, 30);

  if (filtered.length === 0) {
    searchResults.classList.remove("active");
    return;
  }

  filtered.forEach((item) => {
    const li = document.createElement("li");
    li.className = "autocomplete-item";
    li.innerText = item;
    li.onmousedown = (event) => event.preventDefault();
    li.onclick = async () => {
      initAudio();
      $("inp-search").value = item;
      searchResults.classList.remove("active");
      $("inp-search").blur();
      await apagarCamara();
      setOverlay("show", "Buscando producto...", ICON.clock);
      await procesarBusqueda(item);
    };
    searchResults.appendChild(li);
  });
  searchResults.classList.add("active");
}

function bindEvents() {
  $("btn-start").addEventListener("click", async () => {
    if (state.html5QrCode) {
      await apagarCamara();
      setOverlay("show", "Escaneo cancelado", ICON.idle);
      setStartButtonIdle();
    } else {
      await iniciarCamara();
    }
  });
  $("btn-save").addEventListener("click", doSave);
  $("btn-reset").addEventListener("click", resetTablero);
  $("btn-qty-minus").addEventListener("click", () => chgQty(-1));
  $("btn-qty-plus").addEventListener("click", () => chgQty(1));
  $("tgl-take").addEventListener("click", () => setMode("take"));
  $("tgl-add").addEventListener("click", () => setMode("add"));
  $("sel-user").addEventListener("change", guardarMemoria);
  $("sel-loc").addEventListener("change", guardarMemoria);
  $("inp-search").addEventListener("input", (event) => renderAutocomplete(event.target.value));
  $("inp-search").addEventListener("focus", (event) => renderAutocomplete(event.target.value));
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".search-module")) $("search-results").classList.remove("active");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) apagarCamara();
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  cargarMemoria();
  cargarListaProductos(false);
});
