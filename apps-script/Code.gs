/**
 * Inventario Anatomía Patológica - Hospital Argerich
 * Backend Apps Script (v2, dic 2026). Pegar en Extensiones > Apps Script de la planilla.
 *
 * Hojas:
 *   Productos   A:ID  B:Producto  C:Unidad  D:Ubicación  E:Stock  F:Mínimo  G:Activo  H:Notas
 *   Movimientos A:Fecha B:EnvioID C:ID D:Producto E:Tipo F:Cantidad G:Stock después
 *               H:Usuario I:Ubicación J:Estado K:Ref L:Fecha dispositivo
 *   Config      A:Usuarios  B:Ubicaciones
 *   Reponer     fórmula (la escribe setup())
 *
 * API (JSON):
 *   GET  ?action=catalogo            -> {ok, productos[], usuarios[], ubicaciones[], ts}
 *   GET  ?action=ping                -> {ok, ts}
 *   POST (text/plain) {action:'sync', items:[...]} -> {ok, resultados[]}
 *     item mov:      {envioId, tipo:'RETIRO'|'INGRESO', id, cantidad, usuario, fechaDispositivo}
 *     item ajuste:   {envioId, tipo:'AJUSTE', id, contado, usuario, fechaDispositivo}
 *     item deshacer: {envioId, tipo:'DESHACER', ref:<envioId original>, usuario, fechaDispositivo}
 *     item alta:     {envioId, tipo:'ALTA', id, nombre, unidad, ubicacion, stock, usuario}
 *   Cada resultado: {envioId, ok, stock?, id?, duplicado?, aviso?, error?}
 */

var HOJA_PROD = 'Productos';
var HOJA_MOV = 'Movimientos';
var HOJA_CFG = 'Config';
var HOJA_REP = 'Reponer';

var COL = { ID: 1, NOMBRE: 2, UNIDAD: 3, UBIC: 4, STOCK: 5, MINIMO: 6, ACTIVO: 7, NOTAS: 8 };
var MOV_HEADERS = ['Fecha', 'EnvioID', 'ID', 'Producto', 'Tipo', 'Cantidad', 'Stock después',
                   'Usuario', 'Ubicación', 'Estado', 'Ref', 'Fecha dispositivo'];
var PROD_HEADERS = ['ID', 'Producto', 'Unidad', 'Ubicación', 'Stock', 'Mínimo', 'Activo', 'Notas'];
var MAX_LOTE = 50;

/* ---------- HTTP ---------- */

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'catalogo';
    if (action === 'ping') return json_({ ok: true, ts: Date.now() });
    if (action === 'catalogo') return json_(catalogo_());
    return json_({ ok: false, error: 'Acción desconocida: ' + action });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action !== 'sync') return json_({ ok: false, error: 'Acción desconocida' });
    var items = Array.isArray(body.items) ? body.items.slice(0, MAX_LOTE) : [];
    if (!items.length) return json_({ ok: true, resultados: [] });

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Servidor ocupado, se reintenta solo' });
    try {
      var ctx = contexto_();
      var resultados = items.map(function (it) { return procesar_(ctx, it); });
      SpreadsheetApp.flush();
      return json_({ ok: true, resultados: resultados, ts: Date.now() });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Lectura ---------- */

function catalogo_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(HOJA_PROD);
  var last = sh.getLastRow();
  var productos = [];
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, PROD_HEADERS.length).getValues();
    vals.forEach(function (r) {
      var id = String(r[COL.ID - 1]).trim();
      if (!id) return;
      if (esInactivo_(r[COL.ACTIVO - 1])) return;
      productos.push({
        id: id,
        nombre: String(r[COL.NOMBRE - 1]).trim(),
        unidad: String(r[COL.UNIDAD - 1]).trim(),
        ubicacion: String(r[COL.UBIC - 1]).trim(),
        stock: num_(r[COL.STOCK - 1]),
        minimo: r[COL.MINIMO - 1] === '' ? null : num_(r[COL.MINIMO - 1]),
        notas: String(r[COL.NOTAS - 1]).trim()
      });
    });
  }
  var cfg = ss.getSheetByName(HOJA_CFG);
  var cfgVals = cfg.getLastRow() >= 2 ? cfg.getRange(2, 1, cfg.getLastRow() - 1, 2).getValues() : [];
  var usuarios = cfgVals.map(function (r) { return String(r[0]).trim(); }).filter(String);
  var ubicaciones = cfgVals.map(function (r) { return String(r[1]).trim(); }).filter(String);
  return { ok: true, productos: productos, usuarios: usuarios, ubicaciones: ubicaciones, ts: Date.now() };
}

/* ---------- Escritura ---------- */

// Carga en memoria lo necesario para procesar un lote con una sola lectura.
function contexto_() {
  var ss = SpreadsheetApp.getActive();
  var prod = ss.getSheetByName(HOJA_PROD);
  var mov = ss.getSheetByName(HOJA_MOV);
  var last = prod.getLastRow();
  var vals = last >= 2 ? prod.getRange(2, 1, last - 1, PROD_HEADERS.length).getValues() : [];
  var filaPorId = {};
  vals.forEach(function (r, i) {
    var id = String(r[COL.ID - 1]).trim();
    if (id && !(id in filaPorId)) filaPorId[id] = i + 2;
  });
  return { ss: ss, prod: prod, mov: mov, vals: vals, filaPorId: filaPorId };
}

function procesar_(ctx, it) {
  var envioId = String(it && it.envioId || '').trim();
  try {
    if (!envioId) throw new Error('Falta envioId');
    var previo = buscarMovimiento_(ctx, envioId);
    if (previo) {
      // Ya se registró antes (reintento): devolver el mismo resultado, no duplicar.
      return { envioId: envioId, ok: true, duplicado: true, id: previo.id, stock: previo.stockDespues };
    }
    var usuario = String(it.usuario || '').trim();
    if (!usuario) throw new Error('Falta usuario');

    switch (it.tipo) {
      case 'RETIRO':
      case 'INGRESO':
        return movimiento_(ctx, envioId, it.tipo, String(it.id).trim(), cantidad_(it.cantidad), usuario, it);
      case 'AJUSTE':
        return ajuste_(ctx, envioId, String(it.id).trim(), it.contado, usuario, it);
      case 'DESHACER':
        return deshacer_(ctx, envioId, String(it.ref || '').trim(), usuario, it);
      case 'ALTA':
        return alta_(ctx, envioId, it, usuario);
      default:
        throw new Error('Tipo inválido: ' + it.tipo);
    }
  } catch (err) {
    return { envioId: envioId, ok: false, error: String(err && err.message || err) };
  }
}

function movimiento_(ctx, envioId, tipo, id, cant, usuario, it) {
  var p = producto_(ctx, id);
  var delta = tipo === 'RETIRO' ? -cant : cant;
  var nuevo = p.stock + delta;
  setStock_(ctx, p, nuevo);
  registrar_(ctx, envioId, p, tipo, delta, nuevo, usuario, 'OK', '', it.fechaDispositivo);
  var r = { envioId: envioId, ok: true, id: id, stock: nuevo };
  if (nuevo < 0) r.aviso = 'El stock quedó negativo: conviene contar ' + p.nombre;
  return r;
}

function ajuste_(ctx, envioId, id, contado, usuario, it) {
  var c = Number(contado);
  if (!isFinite(c) || c < 0) throw new Error('Conteo inválido');
  var p = producto_(ctx, id);
  var delta = c - p.stock;
  setStock_(ctx, p, c);
  registrar_(ctx, envioId, p, 'AJUSTE', delta, c, usuario, 'OK', '', it.fechaDispositivo);
  return { envioId: envioId, ok: true, id: id, stock: c };
}

function deshacer_(ctx, envioId, ref, usuario, it) {
  if (!ref) throw new Error('Falta el movimiento a deshacer');
  var orig = buscarMovimiento_(ctx, ref);
  if (!orig) throw new Error('No se encontró el movimiento a deshacer');
  if (orig.estado === 'DESHECHO') return { envioId: envioId, ok: true, duplicado: true, id: orig.id, stock: producto_(ctx, orig.id).stock };
  if (orig.tipo === 'DESHACER' || orig.tipo === 'ALTA') throw new Error('Ese movimiento no se puede deshacer');
  var p = producto_(ctx, orig.id);
  var nuevo = p.stock - orig.cantidad;
  setStock_(ctx, p, nuevo);
  ctx.mov.getRange(orig.fila, 10).setValue('DESHECHO');
  registrar_(ctx, envioId, p, 'DESHACER', -orig.cantidad, nuevo, usuario, 'OK', ref, it.fechaDispositivo);
  return { envioId: envioId, ok: true, id: p.id, stock: nuevo };
}

function alta_(ctx, envioId, it, usuario) {
  var id = String(it.id || '').trim();
  var nombre = String(it.nombre || '').trim();
  if (!id || !nombre) throw new Error('Alta: faltan código o nombre');
  if (id in ctx.filaPorId) throw new Error('Ese código ya existe');
  var stock = Number(it.stock) || 0;
  var fila = [id, nombre, String(it.unidad || 'u').trim(), String(it.ubicacion || '').trim(), stock, '', 'SI', 'Alta desde app'];
  ctx.prod.appendRow(fila);
  var n = ctx.prod.getLastRow();
  ctx.prod.getRange(n, COL.ID).setNumberFormat('@').setValue(id);
  ctx.vals.push(fila);
  ctx.filaPorId[id] = n;
  var p = { id: id, nombre: nombre, ubicacion: fila[3], stock: stock, fila: n };
  registrar_(ctx, envioId, p, 'ALTA', stock, stock, usuario, 'OK', '', it.fechaDispositivo);
  return { envioId: envioId, ok: true, id: id, stock: stock };
}

/* ---------- Helpers ---------- */

function producto_(ctx, id) {
  var fila = ctx.filaPorId[id];
  if (!fila) throw new Error('Código ' + id + ' no está en Productos');
  var r = ctx.vals[fila - 2];
  return { id: id, nombre: String(r[COL.NOMBRE - 1]), ubicacion: String(r[COL.UBIC - 1]), stock: num_(r[COL.STOCK - 1]), fila: fila };
}

function setStock_(ctx, p, valor) {
  ctx.prod.getRange(p.fila, COL.STOCK).setValue(valor);
  ctx.vals[p.fila - 2][COL.STOCK - 1] = valor;
  p.stock = valor;
}

function registrar_(ctx, envioId, p, tipo, delta, stockDespues, usuario, estado, ref, fechaDisp) {
  var fd = fechaDisp ? new Date(fechaDisp) : '';
  ctx.mov.appendRow([new Date(), envioId, p.id, p.nombre, tipo, delta, stockDespues, usuario, p.ubicacion, estado, ref, fd]);
  CacheService.getScriptCache().put('env_' + envioId, String(ctx.mov.getLastRow()), 21600);
}

function buscarMovimiento_(ctx, envioId) {
  var fila = Number(CacheService.getScriptCache().get('env_' + envioId)) || 0;
  if (!fila) {
    var last = ctx.mov.getLastRow();
    if (last < 2) return null;
    var cell = ctx.mov.getRange(2, 2, last - 1, 1).createTextFinder(envioId).matchEntireCell(true).findNext();
    if (!cell) return null;
    fila = cell.getRow();
  }
  var r = ctx.mov.getRange(fila, 1, 1, MOV_HEADERS.length).getValues()[0];
  if (String(r[1]) !== envioId) return null;
  return { fila: fila, id: String(r[2]), tipo: String(r[4]), cantidad: num_(r[5]), stockDespues: num_(r[6]), estado: String(r[9]) };
}

function cantidad_(v) {
  var n = Number(v);
  if (!isFinite(n) || n <= 0) throw new Error('Cantidad inválida');
  return n;
}

function num_(v) {
  var n = Number(v);
  return isFinite(n) ? n : 0;
}

function esInactivo_(v) {
  var s = String(v).trim().toUpperCase();
  return s === 'NO' || s === 'FALSE' || s === '0';
}

/* ---------- Setup (correr una vez desde el editor) ---------- */

function setup() {
  var ss = SpreadsheetApp.getActive();
  var prod = ss.getSheetByName(HOJA_PROD) || ss.insertSheet(HOJA_PROD);
  if (prod.getLastRow() === 0) prod.appendRow(PROD_HEADERS);
  prod.setFrozenRows(1);
  prod.getRange('A:A').setNumberFormat('@');

  var mov = ss.getSheetByName(HOJA_MOV) || ss.insertSheet(HOJA_MOV);
  if (mov.getLastRow() === 0) mov.appendRow(MOV_HEADERS);
  mov.setFrozenRows(1);
  mov.getRange('C:C').setNumberFormat('@');

  var cfg = ss.getSheetByName(HOJA_CFG) || ss.insertSheet(HOJA_CFG);
  if (cfg.getLastRow() === 0) {
    cfg.getRange(1, 1, 5, 2).setValues([
      ['Usuarios', 'Ubicaciones'],
      ['Andrea', 'Heladera'],
      ['Sebas', 'Alacena'],
      ['Marina', 'Depósito Central'],
      ['Roberto', '']
    ]);
  }

  var rep = ss.getSheetByName(HOJA_REP) || ss.insertSheet(HOJA_REP);
  rep.clear();
  rep.getRange('A1:F1').setValues([['ID', 'Producto', 'Unidad', 'Ubicación', 'Stock', 'Mínimo']]).setFontWeight('bold');
  rep.getRange('A2').setFormula(
    '=IFERROR(SORT(FILTER({Productos!A2:D,Productos!E2:F},' +
    'Productos!F2:F<>"",Productos!E2:E<=Productos!F2:F,UPPER(Productos!G2:G)<>"NO"),2,TRUE),"Nada para reponer")');
  rep.setFrozenRows(1);

  // Validación: Activo SI/NO, Ubicación según Config.
  var reglaActivo = SpreadsheetApp.newDataValidation().requireValueInList(['SI', 'NO'], true).setAllowInvalid(false).build();
  prod.getRange('G2:G').setDataValidation(reglaActivo);
  var reglaUbic = SpreadsheetApp.newDataValidation().requireValueInRange(cfg.getRange('B2:B'), true).setAllowInvalid(true).build();
  prod.getRange('D2:D').setDataValidation(reglaUbic);

  return 'Listo';
}
