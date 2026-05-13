const CONFIG = {
  sheetProductos: "Productos",
  sheetMovimientos: "Movimientos",
  allowedUsers: ["Andrea", "Sebas", "Marina", "Roberto"],
  allowedLocations: ["Heladera", "Alacena", "Depósito Central"],
  allowedActions: ["take", "add"],
  // Opcional: definir API_TOKEN en Script Properties para exigir token.
  tokenPropertyName: "API_TOKEN"
};

function doGet(e) {
  try {
    assertAuthorized_(e.parameter.token);
    if (e.parameter.list === "1") return json_(listProducts_());
    if (e.parameter.id) return json_(getProduct_(String(e.parameter.id)));
    return json_(error_("Consulta inválida"));
  } catch (err) {
    return json_(error_(err.message));
  }
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents || "{}");
    assertAuthorized_(data.token);
    return json_(saveMovement_(data));
  } catch (err) {
    return json_(error_(err.message));
  }
}

function listProducts_() {
  const sheet = getSheet_(CONFIG.sheetProductos);
  const rows = readRows_(sheet);
  return ok_({ ids: rows.map((row) => row.id).filter(Boolean) });
}

function getProduct_(id) {
  const product = findProduct_(id);
  if (!product) throw new Error("El insumo no existe en el inventario.");
  return ok_({
    producto: product.nombre || product.id,
    stock: Number(product.stock || 0),
    unidad: product.unidad || ""
  });
}

function saveMovement_(data) {
  const id = String(data.id || "").trim();
  const action = String(data.action || "").trim();
  const qty = Number(data.qty);
  const user = String(data.user || "").trim();
  const acopio = String(data.acopio || "").trim();

  if (!id) throw new Error("Producto inválido.");
  if (!CONFIG.allowedActions.includes(action)) throw new Error("Movimiento inválido.");
  if (!Number.isInteger(qty) || qty < 1) throw new Error("Cantidad inválida.");
  if (!CONFIG.allowedUsers.includes(user)) throw new Error("Responsable no autorizado.");
  if (!CONFIG.allowedLocations.includes(acopio)) throw new Error("Ubicación no autorizada.");

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const sheet = getSheet_(CONFIG.sheetProductos);
    const found = findProductRow_(sheet, id);
    if (!found) throw new Error("El insumo no existe en el inventario.");

    const currentStock = Number(found.product.stock || 0);
    const nextStock = action === "take" ? currentStock - qty : currentStock + qty;
    if (nextStock < 0) throw new Error("Stock insuficiente.");

    sheet.getRange(found.rowIndex, found.columns.stock).setValue(nextStock);
    appendMovement_({
      fecha: new Date(),
      id,
      producto: found.product.nombre || id,
      action,
      qty,
      user,
      acopio,
      stockAnterior: currentStock,
      stockFinal: nextStock
    });

    return ok_({ stock: nextStock });
  } finally {
    lock.releaseLock();
  }
}

function appendMovement_(movement) {
  const sheet = getSheet_(CONFIG.sheetMovimientos);
  sheet.appendRow([
    movement.fecha,
    movement.id,
    movement.producto,
    movement.action,
    movement.qty,
    movement.user,
    movement.acopio,
    movement.stockAnterior,
    movement.stockFinal
  ]);
}

function findProduct_(id) {
  const sheet = getSheet_(CONFIG.sheetProductos);
  const found = findProductRow_(sheet, id);
  return found ? found.product : null;
}

function findProductRow_(sheet, id) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return null;
  const headers = values[0].map(normalizeHeader_);
  const columns = {
    id: headers.indexOf("id") + 1,
    nombre: headers.indexOf("nombre") + 1,
    stock: headers.indexOf("stock") + 1,
    unidad: headers.indexOf("unidad") + 1
  };
  if (!columns.id || !columns.stock) throw new Error("La hoja Productos debe tener columnas id y stock.");

  for (let i = 1; i < values.length; i += 1) {
    if (String(values[i][columns.id - 1]).trim() === id) {
      return {
        rowIndex: i + 1,
        columns,
        product: {
          id: String(values[i][columns.id - 1]).trim(),
          nombre: columns.nombre ? String(values[i][columns.nombre - 1]).trim() : "",
          stock: Number(values[i][columns.stock - 1] || 0),
          unidad: columns.unidad ? String(values[i][columns.unidad - 1]).trim() : ""
        }
      };
    }
  }
  return null;
}

function readRows_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(normalizeHeader_);
  return values.slice(1).map((row) => {
    const item = {};
    headers.forEach((header, index) => item[header] = row[index]);
    return item;
  });
}

function getSheet_(name) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) throw new Error(`No existe la hoja ${name}.`);
  return sheet;
}

function normalizeHeader_(value) {
  return String(value || "").trim().toLowerCase();
}

function assertAuthorized_(token) {
  const requiredToken = PropertiesService.getScriptProperties().getProperty(CONFIG.tokenPropertyName);
  if (requiredToken && token !== requiredToken) throw new Error("No autorizado.");
}

function ok_(extra) {
  return Object.assign({ status: "success" }, extra || {});
}

function error_(message) {
  return { status: "error", message: message || "Error inesperado" };
}

function json_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
