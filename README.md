# Inventory Argerich

App web/PWA para registrar ingresos y retiros de insumos del servicio de Patología Argerich.

## Estado del proyecto

- Frontend estático publicado con GitHub Pages.
- Lector QR con `html5-qrcode@2.3.8`.
- Backend externo en Google Apps Script.
- El frontend valida entradas básicas, pero el backend debe ser la autoridad final del inventario.

## Estructura

```text
index.html
manifest.webmanifest
assets/
  icon-192.png
  icon-512.png
  logoargerich.jpeg
src/
  app.js
  styles.css
docs/
  apps-script-backend.gs
```

## Volver atrás

Antes de estos cambios quedó un backup local en:

```text
/Users/leafeuz/Documents/Codex/2026-05-12/use-github-to-review-my-open/backups/Inventory-Argerich-backup-2026-05-13.zip
```

También quedó una rama local de resguardo:

```bash
git switch backup/antes-mejoras-2026-05-13
```

La rama de trabajo es:

```bash
git switch codex/mejoras-seguridad-inventario
```

## Contrato esperado del backend

### Buscar producto

```http
GET ?id=ID_DEL_PRODUCTO
```

Respuesta correcta:

```json
{
  "status": "success",
  "producto": "Nombre",
  "stock": 10,
  "unidad": "unidades"
}
```

### Listar productos

```http
GET ?list=1
```

Respuesta correcta:

```json
{
  "status": "success",
  "ids": ["ABC123", "DEF456"]
}
```

### Guardar movimiento

```http
POST
Content-Type: text/plain;charset=utf-8

{
  "id": "ABC123",
  "action": "take",
  "qty": 1,
  "user": "Andrea",
  "acopio": "Heladera"
}
```

Respuesta correcta:

```json
{
  "status": "success",
  "stock": 9
}
```

Respuesta de error:

```json
{
  "status": "error",
  "message": "Stock insuficiente"
}
```

## Pendiente importante

El archivo `docs/apps-script-backend.gs` tiene un backend recomendado con validaciones. Para que la seguridad sea real, hay que copiarlo/adaptarlo en Google Apps Script y publicar una nueva version del Web App.

## Token opcional

El frontend envia un campo `token` si existe este valor en el navegador:

```js
localStorage.setItem("argerich_api_token", "TOKEN_ELEGIDO")
```

Si en Apps Script se define `API_TOKEN` en Script Properties, el backend recomendado rechaza cualquier pedido sin ese token. Esto no reemplaza un login real, pero reduce escrituras accidentales o externas mientras la app sigue siendo estatica.
