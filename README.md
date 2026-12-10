# Inventario Patología Argerich (v2)

App web (GitHub Pages) + Google Sheets + Apps Script. Costo cero.

- Retiro en 3 toques: **Escanear → apuntar → Retirar**.
- Funciona sin señal: los movimientos quedan en el teléfono y se envían solos al volver la conexión.
- Cada envío tiene un ID único: un reintento nunca duplica un movimiento.
- **Deshacer** desde el aviso o desde Historial.
- Errores reales del servidor (código inexistente, etc.) se muestran en Historial.
- **Reponer**: productos con stock ≤ mínimo (columna Mínimo de la planilla).
- **Contar**: carga el stock real y registra el ajuste.
- Código desconocido → alta rápida.
- Lector QR `html5-qrcode` 2.3.8 incluido en `vendor/` (versión fija, funciona sin CDN).

## Planilla

Hojas: `Productos` (ID, Producto, Unidad, Ubicación, Stock, Mínimo, Activo, Notas), `Movimientos` (registro, no editar a mano),
`Reponer` (fórmula), `Config` (Usuarios, Ubicaciones). Para sacar un producto de la app: Activo = NO.

## Puesta en marcha (una vez)

1. Abrir la planilla → **Extensiones → Apps Script**. Borrar lo que haya y pegar `apps-script/Code.gs`. Guardar.
2. Elegir la función `setup` y **Ejecutar**. Autorizar con tu cuenta.
3. **Implementar → Nueva implementación → Aplicación web**. Ejecutar como: *Yo*. Acceso: *Cualquier persona*. Implementar y copiar la URL que termina en `/exec`.
4. Pegar esa URL en `config.js` (`SCRIPT_URL`).

Si cambiás `Code.gs` más adelante: **Implementar → Administrar implementaciones → editar → Versión nueva** (así la URL no cambia).

## Archivos

`index.html`, `app.js`, `app.css`, `config.js`, `sw.js` (offline; subir `VERSION` al cambiar archivos), `manifest.webmanifest`, `apps-script/Code.gs`.
