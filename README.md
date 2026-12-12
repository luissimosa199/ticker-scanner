# Linewise (Ticket Scanner) - Core API & Worker Engine

> **Chat-to-Webhook & ERP Document Router** — turn WhatsApp snaps, forwarded emails, and PDFs into math-verified line items in seconds.

This repository is evolving from *Ticket Scanner* (a Cencosud supermarket invoice parser) into **Linewise**, a schema-strict document router. Full vision, architecture and roadmap: [docs/PRODUCT-BRIEF.md](docs/PRODUCT-BRIEF.md). The web app, playground and docs live in `tickerscanner-page`.

## Status

| | Today | Target |
|---|---|---|
| Input | Supermarket (Jumbo/Disco/Easy) invoice HTML posted by the client | WhatsApp, email, `POST /v1/extract`, ZIP/PDF batches; photos & PDFs |
| Extraction | OpenAI parse into a fixed `Ticket` shape | Per-tenant strict JSON/Zod schemas, math & tax reconciliation, dedup, vendor memory |
| Output | MongoDB storage, stats, item search | HMAC webhooks, Google Sheets, Drive/S3, NetSuite/QuickBooks, XLSX/CSV |
| Stack | NestJS 10, TypeORM, JWT/Passport, OpenAI | + BullMQ/Redis, Sharp/OpenCV, OAuth vault, billing |

## Target architecture

```text
SourceAdapter (WhatsApp / Email / REST / ZIP)  ->  ExtractionPipeline  ->  SinkAdapter fan-out (on document.confirmed)
```

Roadmap: **Wave 1** core engine (`wi-01`..`wi-13`: OAuth vault, plugin architecture, dynamic schemas, math reconciliation, vendor memory, dedup, batch splitter, sync/async API, signed webhooks, strip stitcher, hybrid PDF, vector vendor recovery, eval harness) -> **Wave 2** channels, sinks, billing & launch -> **Wave 3** MCP server, Xero/Odoo, folder watchers. Details in the brief.

Existing modules map to the target: `tickets` -> documents, `items` -> line items, `open-ai` -> extractor, `fetch-html`/`html-to-markdown` -> legacy `SourceAdapter`.

---

## Current implementation (legacy Ticket Scanner API)

The sections below document what runs today. Endpoints under `/tickets` will be superseded by `POST /v1/extract`.

# Ticket Scanner - Backend

Este es el backend para la aplicación Ticket Scanner. Provee una API REST desarrollada con [NestJS](https://nestjs.com/).

## Descripción

El backend expone endpoints para:

- Autenticación y autorización de usuarios
- Manejo de datos escaneados desde tickets
- Generación de reportes y estadísticas

## Utiliza:

- Base de datos MongoDB
- JWT para manejo de sesiones
- Passport para autenticación
- TypeORM para el mapeo de entidades a la DB

## Entorno de desarrollo

Node.js 24.22.3 es la versión mínima requerida (`package.json` permite versiones posteriores de Node 24). Usa la versión exacta indicada en `.nvmrc`.

Con nvm-windows, ejecuta `nvm install 24.22.3` y `nvm use 24.22.3`.

Node.js 24.22.3 incluye npm 11.19.1; instala las dependencias bloqueadas con `npm ci`.

## Instalación

```
$ npm ci
```

## Ejecución

```
$ npm run start
```

Esto levanta el servidor en `http://localhost:3001`.

## Testing

```
$ npm run test
```

Ejecuta test unitarios con Jest.

## Deploy

El proyecto incluye configuración para desplegar en un contenedor Docker.

## Endpoints

### Autenticación

```
POST /auth/login
```

Inicia sesión y retorna un JWT token de acceso.

Parámetros:

- `email`: Correo del usuario
- `password`: Contraseña

Ejemplo:

```json
{
  "email": "john@email.com",
  "password": "1234"
}
```

### Verifica tu acceso

```
GET /profile
```

Retorna los datos del usuario autenticado.

Requiere JWT token en Authorization header.

### Registro de usuario

```
POST /auth/register
```

Crea una nueva cuenta de usuario.

Parámetros:

- `name`: Nombre del usuario
- `email`: Email (debe ser único)
- `password`: Contraseña

Ejemplo:

```json
{
  "name": "John Doe",
  "email": "john@email.com",
  "password": "1234"
}
```

### Interfaces y objetos

#### Ticket

```
Supermarket = 'DISCO' | 'JUMBO' | 'EASY'

TicketItem {

  name: string;

  quantity: number;

  price: number;

  total: number;

}

Discounts {

  desc_items: { desc_name: string, desc_amount: number }[];

  disc_total: number;

}

Ticket {

  logoLink: string;

  totalAmount: number;

  ticketItems: TicketItem[];

  address: string;

  date: string;

  discounts: Discounts;

  paymentMethod: string;

  og_ticket_url: string;

  supermarket: Supermarket;

  user?: string;

}
```

#### Usuario

```
User {

  id: string;

  email: string;

  name: string;

  password: string;

  image?: string;

}
```

#### Item (resultado de la búsqueda de items)

```
ItemsSearchResult {

  name: string;

  quantity: number;

  price: number;

  total: number;

  logoLink: string;

  date: string;

  og_ticket_url: string;

  supermarket: Supermarket;

  ticketId: string;

}

```

### Escaneo de tickets

```
POST /tickets
```

Crea un nuevo ticket escaneado.

Parámetros:

- `rawTicketHTML`: Texto HTML de la factura escaneada, el HTML debe ser solicitado en el cliente y enviado al servidor
- `supermarket`: Nombre del supermercado en mayúsculas, actualmente se soporta "DISCO", "JUMBO" y "EASY"
- `og_ticket_url`: URL de la factura digital.

Devuelve un objeto "Ticket" sin "user"

```
POST /tickets/save
```

Parámetros:

- `rawTicketHTML`: Texto HTML de la factura escaneada, el HTML debe ser solicitado en el cliente y enviado al servidor
- `supermarket`: Nombre del supermercado en mayúsculas, actualmente se soporta "DISCO", "JUMBO" y "EASY"
- `og_ticket_url`: URL de la factura digital.
- `user`: Email del usuario

Crea y guarda un nuevo ticket escaneado asociado al usuario autenticado.

Requiere JWT token en Authorization header.

### Obtener tickets

```
GET /tickets
```

Obtiene todos los tickets guardados del usuario autenticado.

Requiere JWT token en Authorization header.

```
GET /tickets/:id
```

Obtiene un ticket por su ID, debe pertenecer al usuario autenticado.

Requiere JWT token en Authorization header.

### Eliminar ticket

```
DELETE /tickets/:id
```

Elimina un ticket por su ID, debe pertenecer al usuario autenticado.

Requiere JWT token en Authorization header.

### Búsqueda de productos

```
GET /items?term=:keyword
```

Busca productos en base a keyword, entre los tickets del usuario autenticado.

Requiere JWT token en Authorization header.

---

## Contribuciones

Pull requests son bienvenidos. Para cambios mayores abrir un issue primero para discutir qué modificaciones realizar.

Por consultas o issues contactar a simosa37@gmail.com


## Carga de fotos de tickets

En `/scan`, el navegador prepara una imagen JPEG, PNG o WebP de hasta 4 MiB y la envía como campo multipart `photo` a `POST /api/receipt-uploads`. Next lee la cookie HttpOnly `token` y reenvía la foto a `POST /receipt-uploads` con el JWT del usuario en `Authorization: Bearer`. La API admite hasta 8 MiB. Usá un UUID v4 en `Idempotency-Key` y reutilizalo para reintentar la misma foto con la misma cuenta.

Aplicá en orden las migraciones `receipt_uploads.sql`, `receipt_inference.sql`, `receipt_ticket_link.sql` y `receipt_user_email.sql` del directorio `migrations/`. Las cargas anteriores sin propietario quedan inaccesibles desde la aplicación. La API lee `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` de la configuración de Neon. El bucket privado predeterminado es `uploads`, configurable con `RECEIPT_BUCKET`. El frontend usa su URL existente `NEXT_PUBLIC_TICKER_APP_URL`.

`GET /receipt-uploads/:id` devuelve el estado de la carga y `POST /receipt-uploads/:id/save` guarda el ticket procesado. Ambas rutas requieren el JWT del propietario. La cola pasa por `awaiting_parser`, `processing` y `saved` o `failed`.

### Worker de inferencia (local o cloud OpenAI-compatible)

Aplicá `migrations/receipt_uploads.sql` si la tabla todavía no existe y luego aplicá `migrations/receipt_inference.sql`. Para desarrollo, usá la base y el bucket de staging de la misma rama de Neon.

El pipeline de extracción de tickets (`document-image`, `receipt-normalization` y `receipt-extractor`) vive en `src/receipt-uploads/` y habla contra cualquier proveedor compatible con **OpenAI Chat Completions** (`POST /v1/chat/completions`) mediante `OpenAICompatibleProvider`:

- **Local (`local-inference` + Ollama):**
  - `RECEIPT_INFERENCE_BASE_URL=http://127.0.0.1:8765/v1` (default)
  - `RECEIPT_INFERENCE_API_KEY=<misma clave que INFERENCE_API_KEY en local-inference>`
  - `RECEIPT_INFERENCE_OCR_MODEL=qwen-vision`
- **Vercel AI Gateway / Neon AI Gateway / OpenRouter:**
  - `RECEIPT_INFERENCE_BASE_URL=https://ai-gateway.vercel.sh/v1` (o `https://openrouter.ai/api/v1` o la URL HTTPS de tu Neon AI Gateway)
  - `RECEIPT_INFERENCE_API_KEY=<tu API key>`
  - `RECEIPT_INFERENCE_OCR_MODEL=<modelo vision>` y opcionalmente `RECEIPT_INFERENCE_STRUCTURING_MODEL=<modelo JSON>`
  - Opcional: `RECEIPT_INFERENCE_MODE=two-pass` (default) o `single-pass`, `RECEIPT_INFERENCE_TIMEOUT_MS`.

```sh
npm ci
npm run build
npm run receipts:worker
```

El worker requiere `RECEIPT_WORKER_DATABASE_URL` con la URL de PostgreSQL de la rama y las cuatro variables de almacenamiento S3/Neon. Descarga cada foto del bucket privado, prepara la imagen, ejecuta la extracción contra el proveedor configurado y guarda `tickets`, `items` y `adjustments` en `receipt_uploads.parse_result`. El estado `saved` indica que el JSON quedó persistido en la carga privada.

### Benchmark de fotos y modelos

```sh
npm run build
npm run receipts:benchmark -- ../samples --output results/receipt-report.html
```

Podés pasar `--base-url`, `--ocr-model`, `--structuring-model` y `--mode two-pass|single-pass` para comparar precisión, reconciliación de importes, latencia y consumo de tokens entre Ollama local y proveedores cloud sobre las mismas muestras.
