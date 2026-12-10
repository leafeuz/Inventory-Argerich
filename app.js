/* Inventario Patología Argerich - cliente v2 (dic 2026)
 * - Retiro en 3 toques: Escanear -> apuntar -> Retirar.
 * - Cola sin conexión: todo movimiento se guarda en el teléfono y se envía cuando hay señal.
 * - Cada envío lleva un envioId único: si se reintenta, el servidor no lo duplica.
 * - Deshacer: si no se envió, se borra de la cola; si ya se envió, se manda un DESHACER.
 */
(function () {
  'use strict';

  var URL_API = (window.INV_CONFIG && window.INV_CONFIG.SCRIPT_URL) || '';
  var K = { user: 'inv2_user', cat: 'inv2_catalogo', hist: 'inv2_hist' };
  var USUARIOS_DEFAULT = ['Andrea', 'Sebas', 'Marina', 'Roberto'];
  var UBIC_DEFAULT = ['Heladera', 'Alacena', 'Depósito Central'];
  var MAX_HIST = 60;
  var LOTE = 50;

  var state = {
    user: localStorage.getItem(K.user) || '',
    cat: leer(K.cat, { productos: [], usuarios: [], ubicaciones: [], ts: 0 }),
    hist: leer(K.hist, []),   // más nuevo primero
    syncing: false,
    online: navigator.onLine,
    lastError: ''
  };

  var $ = function (id) { return document.getElementById(id); };
  var scanner = null, scanBusy = false, toastTimer = null;
  var bloqueoHasta = 0; // evita que un doble toque "atraviese" una hoja que se acaba de cerrar
  var ICO_CHEV = '<svg viewBox="0 0 24 24" class="ico chev" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  /* ---------- util ---------- */
  function leer(k, def) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (e) { return def; } }
  function guardar(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
    var h = Array.prototype.map.call(a, function (b) { return (b + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // Háptico: Android usa vibrate(); iPhone (iOS 18+) no tiene vibrate, pero un <input switch>
  // dispara el "tic" del sistema al tocarlo. Solo funciona dentro de un toque del usuario.
  var hapLabel = null;
  function vibrar(ms) {
    if (navigator.vibrate) { navigator.vibrate(ms || 12); return; }
    try {
      if (!hapLabel) {
        hapLabel = document.createElement('label'); hapLabel.setAttribute('aria-hidden', 'true'); hapLabel.style.display = 'none';
        var i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); i.tabIndex = -1;
        hapLabel.appendChild(i); document.body.appendChild(hapLabel);
      }
      hapLabel.click();
    } catch (e) {}
  }
  function fmt(n) { return (Math.round(Number(n) * 100) / 100).toLocaleString('es-AR'); }
  function hora(ts) { var d = new Date(ts); return d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }); }

  /* ---------- catálogo + stock local ---------- */
  // Stock que se muestra = stock del servidor + efecto de lo pendiente (en orden).
  function productos() {
    var map = {}, lista = [];
    state.cat.productos.forEach(function (p) { var c = Object.assign({}, p); map[c.id] = c; lista.push(c); });
    state.hist.slice().reverse().forEach(function (h) {
      if (h.estado !== 'pend') return;
      if (h.tipo === 'ALTA' && !map[h.id]) {
        var n = { id: h.id, nombre: h.nombre, unidad: h.unidad, ubicacion: h.ubicacion, stock: Number(h.stock) || 0, minimo: null, notas: '', pendiente: true };
        map[n.id] = n; lista.push(n); return;
      }
      var p = map[h.id]; if (!p) return;
      if (h.tipo === 'AJUSTE') p.stock = Number(h.contado);
      else if (typeof h.delta === 'number') p.stock += h.delta;
    });
    return { map: map, lista: lista };
  }
  function buscarProducto(code) {
    var c = String(code || '').trim(); if (!c) return null;
    var m = productos().map;
    if (m[c]) return m[c];
    var lc = c.toLowerCase();
    for (var k in m) if (k.toLowerCase() === lc) return m[k];
    return null;
  }

  /* ---------- red ---------- */
  function fetchT(url, opt, ms) {
    var ctrl = new AbortController(); var t = setTimeout(function () { ctrl.abort(); }, ms || 20000);
    opt = Object.assign({ signal: ctrl.signal, redirect: 'follow', cache: 'no-store' }, opt || {});
    return fetch(url, opt).finally(function () { clearTimeout(t); });
  }

  function leerJSON(r) {
    if (!r.ok) throw new Error('El servidor respondió con error (' + r.status + ')');
    return r.json().catch(function () { throw new Error('El servidor respondió algo inesperado'); });
  }

  function cargarCatalogo() {
    if (!URL_API) return Promise.resolve();
    return fetchT(URL_API + '?action=catalogo&t=' + Date.now())
      .then(leerJSON)
      .then(function (res) {
        if (!res.ok) throw new Error(res.error || 'Error del servidor');
        state.cat = { productos: res.productos || [], usuarios: res.usuarios || [], ubicaciones: res.ubicaciones || [], ts: res.ts || Date.now() };
        guardar(K.cat, state.cat);
        state.lastError = '';
        render();
      })
      .catch(function (e) { state.lastError = mensajeRed(e); render(); });
  }

  function mensajeRed(e) {
    if (!navigator.onLine) return 'Sin conexión';
    if (e && e.name === 'AbortError') return 'El servidor tardó demasiado';
    // Safari: "Load failed"; Chrome: "Failed to fetch"; Firefox: "NetworkError…"
    if (!e || e.name === 'TypeError' || /load failed|failed to fetch|networkerror/i.test(e.message || '')) return 'No se pudo conectar con el servidor';
    return e.message || 'Error de conexión';
  }

  function sincronizar() {
    if (!URL_API || state.syncing) return Promise.resolve();
    var pend = state.hist.filter(function (h) { return h.estado === 'pend'; }).reverse().slice(0, LOTE);
    if (!pend.length) return cargarCatalogo();
    state.syncing = true; renderBadge();
    var items = pend.map(function (h) {
      return { envioId: h.envioId, tipo: h.tipo, id: h.id, cantidad: h.cantidad, contado: h.contado, ref: h.ref,
               nombre: h.nombre, unidad: h.unidad, ubicacion: h.ubicacion, stock: h.stock,
               usuario: h.usuario, fechaDispositivo: new Date(h.ts).toISOString() };
    });
    return fetchT(URL_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'sync', items: items }) }, 30000)
      .then(leerJSON)
      .then(function (res) {
        if (!res.ok) throw new Error(res.error || 'Error del servidor');
        var errores = 0, avisos = [];
        (res.resultados || []).forEach(function (r) {
          var h = state.hist.find(function (x) { return x.envioId === r.envioId; });
          if (!h) return;
          if (r.ok) {
            h.estado = 'ok'; h.stockServer = r.stock; if (r.aviso) avisos.push(r.aviso);
            // Reflejar ya el stock del servidor, sin esperar a recargar el catálogo.
            var cp = state.cat.productos.find(function (x) { return x.id === (r.id || h.id); });
            if (cp && typeof r.stock === 'number') cp.stock = r.stock;
            else if (!cp && h.tipo === 'ALTA') state.cat.productos.push({ id: h.id, nombre: h.nombre, unidad: h.unidad, ubicacion: h.ubicacion || '', stock: Number(r.stock) || 0, minimo: null, notas: '' });
          }
          else { h.estado = 'err'; h.error = r.error || 'Error'; errores++; }
        });
        guardar(K.hist, state.hist);
        guardar(K.cat, state.cat);
        state.lastError = '';
        if (errores) toast(errores === 1 ? 'Un movimiento fue rechazado. Mirá el Historial.' : errores + ' movimientos rechazados. Mirá el Historial.', null, true);
        else if (avisos.length) toast(avisos[0], null, true);
      })
      .catch(function (e) { state.lastError = mensajeRed(e); })
      .finally(function () {
        state.syncing = false;
        render();
        if (!state.lastError) {
          var quedan = state.hist.some(function (h) { return h.estado === 'pend'; });
          return quedan ? sincronizar() : cargarCatalogo();
        }
      });
  }

  /* ---------- registrar ---------- */
  function registrar(tipo, p, extra) {
    var h = Object.assign({ envioId: uuid(), tipo: tipo, id: p.id, nombre: p.nombre, unidad: p.unidad || '', ts: Date.now(), usuario: state.user, estado: 'pend' }, extra || {});
    state.hist.unshift(h);
    recortarHist();
    guardar(K.hist, state.hist);
    vibrar(30);
    render();
    sincronizar();
    return h;
  }
  function recortarHist() {
    var keep = [], viejos = 0;
    state.hist.forEach(function (h) {
      if (h.estado === 'pend' || h.estado === 'err') keep.push(h);
      else if (viejos++ < MAX_HIST) keep.push(h);
    });
    state.hist = keep;
  }

  function deshacer(envioId) {
    var h = state.hist.find(function (x) { return x.envioId === envioId; });
    if (!h || h.deshecho) return;
    if (h.estado === 'pend' || h.estado === 'err') {
      if (h.tipo === 'DESHACER') { var o = state.hist.find(function (x) { return x.envioId === h.ref; }); if (o) o.deshecho = false; }
      state.hist = state.hist.filter(function (x) { return x !== h; });
      guardar(K.hist, state.hist); vibrar(); render(); toast('Deshecho: ' + h.nombre, null, false, true); return;
    }
    if (h.tipo === 'ALTA' || h.tipo === 'DESHACER') return;
    h.deshecho = true;
    registrar('DESHACER', { id: h.id, nombre: h.nombre, unidad: h.unidad }, { ref: h.envioId, delta: typeof h.delta === 'number' ? -h.delta : undefined, refTipo: h.tipo });
    toast('Deshecho: ' + h.nombre, null, false, true);
  }

  /* ---------- UI: render ---------- */
  function render() { renderBadge(); renderUser(); renderResultados(); renderReponer(); renderHist(); renderBanners(); }

  function renderBadge() {
    var b = $('sync-badge');
    var pend = state.hist.filter(function (h) { return h.estado === 'pend'; }).length;
    var err = state.hist.filter(function (h) { return h.estado === 'err'; }).length;
    var txt, cls = '', ico = '<span class="dot"></span>';
    if (!URL_API) { txt = 'Sin configurar'; cls = 'err'; }
    else if (err) { txt = err + ' con error'; cls = 'err'; }
    else if (pend) { txt = state.syncing ? 'Enviando…' : pend + ' sin enviar'; cls = navigator.onLine ? 'pend' : 'off'; if (state.syncing) ico = '<span class="spin"></span>'; }
    else if (!navigator.onLine) { txt = 'Sin señal'; cls = 'off'; }
    else if (state.lastError) { txt = 'Sin servidor'; cls = 'pend'; }
    else txt = 'Al día';
    b.className = 'badge' + (cls ? ' ' + cls : '');
    b.innerHTML = ico + esc(txt);
    b.setAttribute('aria-label', 'Estado: ' + txt + '. Tocá para ver el historial');
    var hc = $('hist-count'); hc.textContent = (pend + err) ? String(pend + err) : '';
  }

  function renderUser() { $('user-chip').textContent = state.user || '¿Quién sos?'; }

  function renderBanners() {
    var pend = state.hist.filter(function (h) { return h.estado === 'pend'; }).length;
    var err = state.hist.filter(function (h) { return h.estado === 'err'; }).length;
    var html = '';
    if (state.lastError && !state.syncing) {
      html = '<div class="banner' + (navigator.onLine ? '' : ' pend') + '"><div class="grow">' + esc(state.lastError) + '.' +
        (pend ? ' ' + pend + (pend === 1 ? ' movimiento queda guardado' : ' movimientos quedan guardados') + ' y se envía' + (pend === 1 ? '' : 'n') + ' solo' + (pend === 1 ? '' : 's') + '.' : ' El stock puede no estar actualizado.') +
        '</div><button type="button" data-sync="1">Reintentar</button></div>';
    }
    $('home-banner').innerHTML = html;
    $('rep-banner').innerHTML = html;
    $('hist-banner').innerHTML = html + (err ? '<div class="banner"><div class="grow">' + (err === 1 ? 'Un movimiento fue rechazado' : err + ' movimientos fueron rechazados') + ' por el servidor. Revisalos abajo.</div></div>' : '');
  }

  function itemProducto(p) {
    var low = p.minimo != null && p.stock <= p.minimo;
    return '<li class="tap" data-id="' + esc(p.id) + '"><div class="grow"><div class="name">' + esc(p.nombre) + '</div>' +
      '<div class="meta">' + esc(p.id) + (p.ubicacion ? ' · ' + esc(p.ubicacion) : '') + (p.notas ? ' · ' + esc(p.notas) : '') + '</div></div>' +
      '<div class="qty' + (low || p.stock <= 0 ? ' low' : '') + '">' + fmt(p.stock) + ' <span class="u">' + esc(p.unidad || '') + '</span></div>' + ICO_CHEV + '</li>';
  }

  function renderResultados() {
    var q = norm($('q').value).trim();
    var lista = productos().lista;
    var out;
    if (q) {
      var toks = q.split(/\s+/);
      out = lista.filter(function (p) { var t = norm(p.nombre + ' ' + p.id + ' ' + (p.notas || '')); return toks.every(function (k) { return t.indexOf(k) >= 0; }); }).slice(0, 40);
      $('results').innerHTML = out.length ? out.map(itemProducto).join('') : '<li class="empty">Sin resultados para “' + esc($('q').value) + '”</li>';
    } else {
      var vistos = {}, recientes = [];
      var m = productos().map;
      state.hist.forEach(function (h) { if (!vistos[h.id] && m[h.id] && recientes.length < 6) { vistos[h.id] = 1; recientes.push(m[h.id]); } });
      var n0 = state.cat.productos.length;
      $('results').innerHTML = recientes.length ? '<li class="section-label" style="display:block;background:none;border:0;min-height:0;padding:0;margin:14px 4px 8px">Recientes</li>' + recientes.map(itemProducto).join('')
        : (!n0 && URL_API && !state.lastError ? '<li class="skel"></li><li class="skel"></li><li class="skel"></li>' : '');
    }
    var n = state.cat.productos.length;
    $('catalog-info').textContent = n ? n + ' productos' + (state.cat.ts ? ' · actualizado ' + hora(state.cat.ts) : '') : (URL_API ? (state.lastError ? 'No se pudieron cargar los productos.' : 'Cargando productos…') : 'Falta configurar la URL del servidor (config.js).');
  }

  function renderReponer() {
    var lista = productos().lista;
    var conMin = lista.filter(function (p) { return p.minimo != null && p.stock <= p.minimo; });
    var agot = $('chk-agotados').checked ? lista.filter(function (p) { return p.minimo == null && p.stock <= 0; }) : [];
    var todo = conMin.concat(agot).sort(function (a, b) { return a.nombre.localeCompare(b.nombre); });
    $('reponer-list').innerHTML = todo.length ? todo.map(function (p) {
      var falta = p.minimo != null ? ' · mín. ' + fmt(p.minimo) : '';
      return itemProducto(p).replace('</div></div>', falta ? esc(falta) + '</div></div>' : '</div></div>');
    }).join('') : '<li class="empty">' + (lista.some(function (p) { return p.minimo != null; }) ? 'Nada para reponer.' : 'Todavía no hay mínimos cargados en la planilla.') + '</li>';
    $('rep-count').textContent = conMin.length ? String(conMin.length) : '';
  }

  var TXT = { RETIRO: 'Retiro', INGRESO: 'Ingreso', AJUSTE: 'Conteo', DESHACER: 'Deshacer', ALTA: 'Alta' };
  function renderHist() {
    if (!state.hist.length) { $('hist-list').innerHTML = '<li class="empty">Todavía no registraste nada desde este teléfono.</li>'; return; }
    $('hist-list').innerHTML = state.hist.map(function (h) {
      var cant = h.tipo === 'AJUSTE' ? '= ' + fmt(h.contado) : h.tipo === 'ALTA' ? fmt(h.stock) : h.tipo === 'DESHACER' ? '' : (h.tipo === 'RETIRO' ? '−' : '+') + fmt(h.cantidad);
      var st = h.deshecho ? '<span class="state undone">Deshecho</span>' :
        h.estado === 'pend' ? '<span class="state pend">Sin enviar</span>' :
        h.estado === 'err' ? '<span class="state err">Rechazado</span>' : '<span class="state ok">Enviado</span>';
      var acciones = '';
      if (h.estado === 'err') acciones = '<div class="err-msg">' + esc(h.error) + '</div><div class="acciones"><button type="button" class="linkbtn" data-retry="' + h.envioId + '">Reintentar</button><button type="button" class="linkbtn danger" data-undo="' + h.envioId + '">Descartar</button></div>';
      else if (!h.deshecho && h.tipo !== 'DESHACER' && h.tipo !== 'ALTA') acciones = '<div class="acciones"><button type="button" class="linkbtn" data-undo="' + h.envioId + '">Deshacer</button></div>';
      return '<li><div class="grow"><div class="name">' + esc(TXT[h.tipo] || h.tipo) + ' ' + esc(cant) + ' · ' + esc(h.nombre) + '</div>' +
        '<div class="meta">' + hora(h.ts) + ' · ' + esc(h.usuario) + (h.stockServer != null && h.estado === 'ok' ? ' · quedó ' + fmt(h.stockServer) : '') + '</div>' + acciones + '</div>' + st + '</li>';
    }).join('');
  }

  /* ---------- UI: hoja de producto ---------- */
  var qty = 1;
  function abrirProducto(p, modo) {
    qty = 1;
    var b = $('sheet-body');
    var low = p.minimo != null && p.stock <= p.minimo;
    var cab = '<div class="p-name">' + esc(p.nombre) + '</div>' +
      '<div class="p-meta">' + esc(p.id) + (p.ubicacion ? ' · ' + esc(p.ubicacion) : '') + (p.notas ? ' · ' + esc(p.notas) : '') + (p.pendiente ? ' · alta sin enviar' : '') + '</div>' +
      '<div class="p-stock">Hay <b class="' + (low || p.stock <= 0 ? 'low' : '') + '">' + fmt(p.stock) + '</b> ' + esc(p.unidad || '') + (p.minimo != null ? ' · mín. ' + fmt(p.minimo) : '') + '</div>';
    if (modo === 'contar') {
      b.innerHTML = cab + '<div class="field" id="f-contado"><label for="inp-contado">¿Cuántos hay en total?</label><input id="inp-contado" class="big" type="number" inputmode="decimal" min="0" step="any" enterkeyhint="done" value="' + esc(p.stock) + '"></div>' +
        '<button type="button" class="btn btn-azul" id="b-contar">Guardar conteo</button><button type="button" class="btn btn-light" id="b-volver">Volver</button>';
      $('inp-contado').onkeydown = function (e) { if (e.key === 'Enter') $('b-contar').click(); };
      $('b-contar').onclick = function () {
        var v = Number($('inp-contado').value);
        if (!isFinite(v) || v < 0 || $('inp-contado').value === '') { marcarError('f-contado', 'Escribí un número (0 o más).'); $('inp-contado').focus(); return; }
        cerrarSheet(); var h = registrar('AJUSTE', p, { contado: v, delta: v - p.stock });
        toast('Conteo: ' + p.nombre + ' = ' + fmt(v), h.envioId, false, true);
      };
      $('b-volver').onclick = function () { abrirProducto(buscarProducto(p.id) || p); };
      abrirSheet(); setTimeout(function () { var i = $('inp-contado'); i.focus(); i.select(); }, 50); return;
    }
    var u = p.unidad ? ' ' + esc(p.unidad) : '';
    b.innerHTML = cab +
      '<div class="stepper"><button type="button" id="b-menos" aria-label="Uno menos">−</button><input id="v-qty" class="val" type="number" inputmode="decimal" min="1" step="any" value="1" aria-label="Cantidad" enterkeyhint="done"><button type="button" id="b-mas" aria-label="Uno más">+</button></div>' +
      '<div class="quick"><button type="button" data-add="5">+5</button><button type="button" data-add="10">+10</button><button type="button" data-add="50">+50</button></div>' +
      '<button type="button" class="btn btn-retirar" id="b-retirar">Retirar 1' + u + '</button>' +
      '<div class="row2"><button type="button" class="btn btn-ingresar" id="b-ingresar">Ingresar 1</button><button type="button" class="btn btn-light" id="b-cont">Contar</button></div>';
    var pintar = function () { $('b-retirar').innerHTML = 'Retirar ' + fmt(qty) + u; $('b-ingresar').textContent = 'Ingresar ' + fmt(qty); };
    var setQ = function (n) { qty = Math.max(1, Math.round(n * 100) / 100); $('v-qty').value = qty; pintar(); };
    repetir($('b-menos'), function () { setQ(qty - 1); });
    repetir($('b-mas'), function () { setQ(qty + 1); });
    b.querySelectorAll('[data-add]').forEach(function (x) { x.onclick = function () { vibrar(); setQ(qty + Number(x.dataset.add)); }; });
    $('v-qty').onfocus = function () { var i = this; setTimeout(function () { i.select(); }, 0); };
    $('v-qty').onkeydown = function (e) { if (e.key === 'Enter') this.blur(); };
    $('v-qty').oninput = function () { var n = Number(this.value); if (isFinite(n) && n > 0) { qty = n; pintar(); } };
    $('v-qty').onblur = function () { setQ(qty); };
    $('b-retirar').onclick = function () { mover('RETIRO', p); };
    $('b-ingresar').onclick = function () { mover('INGRESO', p); };
    $('b-cont').onclick = function () { abrirProducto(p, 'contar'); };
    abrirSheet();
  }
  // Botón que repite mientras se mantiene apretado (para cargar cantidades grandes).
  // Toque normal = click (cuenta como gesto del usuario, así el háptico funciona en iPhone).
  function repetir(btn, fn) {
    var t1 = null, t2 = null, repitio = false, n = 0;
    var parar = function () { clearTimeout(t1); clearInterval(t2); t1 = t2 = null; };
    btn.addEventListener('pointerdown', function () {
      parar(); repitio = false; n = 0;
      t1 = setTimeout(function () {
        repitio = true;
        t2 = setInterval(function () { n++; fn(); if (n > 20) fn(); }, 110); // acelera después de ~2 s
      }, 450);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { btn.addEventListener(ev, parar); });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    btn.addEventListener('click', function () { if (repitio) { repitio = false; return; } vibrar(); fn(); });
  }

  function marcarError(fieldId, msg) {
    var f = $(fieldId); if (!f) return;
    f.classList.add('bad');
    var h = f.querySelector('.hint'); if (!h) { h = document.createElement('div'); h.className = 'hint'; f.appendChild(h); }
    h.textContent = msg;
  }

  function mover(tipo, p) {
    if (!(qty > 0)) return;
    cerrarSheet();
    var h = registrar(tipo, p, { cantidad: qty, delta: tipo === 'RETIRO' ? -qty : qty });
    var queda = (buscarProducto(p.id) || {}).stock;
    toast((tipo === 'RETIRO' ? 'Retiraste ' : 'Ingresaste ') + fmt(qty) + ' · ' + p.nombre + (queda != null ? ' (quedan ' + fmt(queda) + ')' : ''), h.envioId, false, true);
  }

  function abrirAlta(code) {
    var ubic = state.cat.ubicaciones.length ? state.cat.ubicaciones : UBIC_DEFAULT;
    $('sheet-body').innerHTML = '<div class="p-name">Código no encontrado</div><div class="p-meta">' + esc(code) + '</div>' +
      '<div class="warn">Este código no está en la planilla. Si es un producto nuevo, dalo de alta.</div>' +
      '<div class="field" id="f-nombre"><label for="a-nombre">Nombre</label><input id="a-nombre" type="text" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="next"></div>' +
      '<div class="row2"><div class="field"><label for="a-unidad">Unidad</label><input id="a-unidad" type="text" value="u" autocomplete="off" autocapitalize="off" enterkeyhint="next"></div>' +
      '<div class="field"><label for="a-stock">Stock actual</label><input id="a-stock" type="number" inputmode="decimal" min="0" value="0" enterkeyhint="done"></div></div>' +
      '<div class="field"><label for="a-ubic">Ubicación</label><select id="a-ubic"><option value="">Sin ubicación</option>' + ubic.map(function (u) { return '<option>' + esc(u) + '</option>'; }).join('') + '</select></div>' +
      '<button type="button" class="btn btn-azul" id="b-alta">Dar de alta</button><button type="button" class="btn btn-light" id="b-cancel">Cancelar</button>';
    $('a-stock').onfocus = function () { var i = this; setTimeout(function () { i.select(); }, 0); };
    $('b-cancel').onclick = cerrarSheet;
    $('b-alta').onclick = function () {
      var nombre = $('a-nombre').value.trim(); if (!nombre) { marcarError('f-nombre', 'Escribí el nombre del producto.'); $('a-nombre').focus(); return; }
      var p = { id: code, nombre: nombre.toUpperCase(), unidad: $('a-unidad').value.trim() || 'u' };
      cerrarSheet();
      registrar('ALTA', p, { ubicacion: $('a-ubic').value, stock: Number($('a-stock').value) || 0 });
      toast('Alta: ' + p.nombre, null, false, true);
    };
    abrirSheet(); setTimeout(function () { $('a-nombre').focus(); }, 50);
  }

  function abrirSheet() { $('sheet').classList.remove('hidden'); $('sheet').querySelector('.sheet').scrollTop = 0; document.body.classList.add('locked'); }
  function cerrarSheet() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    $('sheet').classList.add('hidden'); document.body.classList.remove('locked');
    bloqueoHasta = Date.now() + 450;
  }

  function elegirUsuario(obligatorio) {
    var us = state.cat.usuarios.length ? state.cat.usuarios : USUARIOS_DEFAULT;
    $('who-list').innerHTML = us.map(function (u) { return '<button type="button" data-u="' + esc(u) + '"' + (u === state.user ? ' class="sel"' : '') + '>' + esc(u) + '</button>'; }).join('');
    $('who').classList.remove('hidden');
    $('who').dataset.obligatorio = obligatorio ? '1' : '';
  }

  /* ---------- toast ---------- */
  function toast(msg, undoId, esError, esOk) {
    var t = $('toast');
    t.className = 'toast' + (esError ? ' err' : esOk ? ' ok' : '');
    t.innerHTML = '<div class="grow">' + esc(msg) + '</div>' + (undoId ? '<button type="button" data-undo="' + undoId + '">Deshacer</button>' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, undoId ? 9000 : 4500);
  }

  /* ---------- escáner ---------- */
  function abrirEscaner() {
    if (!state.user) { elegirUsuario(true); return; }
    if (!window.Html5Qrcode) { toast('El lector no cargó. Recargá la app.', null, true); return; }
    $('scanner').classList.remove('hidden');
    scanBusy = false;
    scanner = new Html5Qrcode('reader', { verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
    var cfg = { fps: 12, qrbox: function (w, h) { var s = Math.floor(Math.min(w, h) * 0.7); return { width: s, height: s }; }, aspectRatio: 1 };
    $('scan-msg').textContent = 'Abriendo cámara…';
    var s = scanner;
    s.start({ facingMode: 'environment' }, cfg, onScan, function () {})
      .catch(function () {
        return Html5Qrcode.getCameras().then(function (cams) {
          if (!cams || !cams.length) throw new Error('sin cámara');
          var back = cams.find(function (c) { return /back|rear|trasera|environment/i.test(c.label); }) || cams[cams.length - 1];
          return s.start(back.id, cfg, onScan, function () {});
        });
      })
      .then(function () { if (scanner === s && !scanBusy) $('scan-msg').textContent = 'Apuntá al código'; })
      .catch(function () { if (scanner === s) $('scan-msg').textContent = 'No se pudo abrir la cámara. En Ajustes del iPhone › Safari › Cámara, elegí "Permitir", y volvé a intentar.'; });
  }
  function cerrarEscaner() {
    $('scanner').classList.add('hidden');
    var s = scanner; scanner = null;
    if (s) { try { s.stop().then(function () { s.clear(); }).catch(function () {}); } catch (e) {} }
  }
  function onScan(texto) {
    if (scanBusy) return; scanBusy = true;
    vibrar(30);
    cerrarEscaner();
    var code = String(texto).trim();
    var p = buscarProducto(code);
    if (p) abrirProducto(p); else abrirAlta(code);
  }

  /* ---------- eventos ---------- */
  function navegar(v) {
    document.querySelectorAll('.view').forEach(function (s) { s.classList.toggle('active', s.id === 'view-' + v); });
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === v); });
    window.scrollTo(0, 0);
  }

  // Sin zoom: Safari ignora user-scalable=no, así que se frena el gesto de pellizco a mano.
  function bloquearZoom() {
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (ev) {
      document.addEventListener(ev, function (e) { e.preventDefault(); }, { passive: false });
    });
    document.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
    // Respaldo para iOS viejos que no respetan touch-action: anula el zoom de doble toque.
    var ultimo = 0, x0 = 0, y0 = 0;
    document.addEventListener('touchstart', function (e) { var t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; }, { passive: true });
    document.addEventListener('touchend', function (e) {
      var t = e.changedTouches[0];
      if (e.touches.length || Math.abs(t.clientX - x0) > 10 || Math.abs(t.clientY - y0) > 10) { ultimo = 0; return; } // fue un deslizamiento
      var ahora = Date.now();
      if (ahora - ultimo < 350 && !e.target.closest('input, textarea, select')) {
        e.preventDefault();
        // preventDefault cancela también el click: lo generamos a mano para que el segundo toque cuente.
        var el = e.target.closest('button, [data-id], label, a');
        if (el && !el.disabled) el.click();
      }
      ultimo = ahora;
    }, { passive: false });
    document.addEventListener('touchstart', function () {}, { passive: true }); // activa :active en iOS
  }

  function init() {
    bloquearZoom();
    // Capturar clicks fantasma justo después de cerrar una hoja (doble toque en Retirar, etc.)
    document.addEventListener('click', function (e) {
      if (Date.now() < bloqueoHasta && !e.target.closest('#toast')) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    $('btn-scan').onclick = abrirEscaner;
    $('btn-scan-close').onclick = cerrarEscaner;
    $('sheet-x').onclick = cerrarSheet;
    $('sheet').addEventListener('click', function (e) { if (e.target === this) cerrarSheet(); });
    $('q').addEventListener('input', renderResultados);
    $('chk-agotados').onchange = renderReponer;
    $('user-chip').onclick = function () { elegirUsuario(false); };
    $('sync-badge').onclick = function () { navegar('historial'); sincronizar(); };
    document.querySelectorAll('.tab').forEach(function (t) { t.onclick = function () { navegar(t.dataset.view); }; });

    document.addEventListener('click', function (e) {
      var li = e.target.closest('li[data-id]');
      if (li) {
        if (!state.user) { elegirUsuario(true); return; }
        var p = buscarProducto(li.dataset.id); if (p) { $('q').blur(); abrirProducto(p); } return;
      }
      var sy = e.target.closest('[data-sync]');
      if (sy) { vibrar(); state.lastError = ''; render(); sincronizar(); return; }
      var u = e.target.closest('[data-undo]');
      if (u) { deshacer(u.dataset.undo); $('toast').classList.add('hidden'); return; }
      var r = e.target.closest('[data-retry]');
      if (r) { var h = state.hist.find(function (x) { return x.envioId === r.dataset.retry; }); if (h) { h.estado = 'pend'; h.error = ''; guardar(K.hist, state.hist); render(); sincronizar(); } return; }
      var w = e.target.closest('#who-list button');
      if (w) { vibrar(); state.user = w.dataset.u; localStorage.setItem(K.user, state.user); $('who').classList.add('hidden'); render(); return; }
      if (e.target.id === 'who' && !$('who').dataset.obligatorio) $('who').classList.add('hidden');
    });

    window.addEventListener('online', function () { render(); sincronizar(); });
    window.addEventListener('offline', renderBadge);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { cerrarEscaner(); return; }
      sincronizar();
    });
    setInterval(function () { if (!document.hidden) sincronizar(); }, 30000);

    render();
    if (!state.user) elegirUsuario(true);
    sincronizar();

    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
