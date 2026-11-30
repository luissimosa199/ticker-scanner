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

La ruta `/scan` de Next envía la foto directamente a `POST /receipt-uploads` con el campo multipart `photo`. La API requiere un token privado en `Authorization: Bearer` y un UUID v4 en `Idempotency-Key`. Reutilizá el mismo ID para reintentar la misma foto. Los formatos admitidos son JPEG, PNG y WebP, con un máximo de 8 MiB.

Para habilitar la carga, configurá `RECEIPT_UPLOAD_KEY` con un secreto aleatorio de al menos 32 bytes en la API y aplicá `migrations/receipt_uploads.sql` a la base de datos de la aplicación. La API lee `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` de la configuración de Neon. El bucket privado predeterminado es `uploads`, configurable con `RECEIPT_BUCKET`. El frontend usa su URL existente `NEXT_PUBLIC_TICKER_APP_URL`.

`GET /receipt-uploads/:id` requiere la misma autorización y devuelve el estado de la carga. La cola pasa por `awaiting_parser`, `processing` y `saved` o `failed`.

### Worker local de inferencia

Aplicá `migrations/receipt_uploads.sql` si la tabla todavía no existe y luego aplicá `migrations/receipt_inference.sql`. Para desarrollo, usá la base y el bucket de staging de la misma rama de Neon.

Iniciá [local-inference](https://github.com/luissimosa199/local-inference) y ejecutá el worker de este repositorio en la misma máquina.

```sh
npm ci
npm run build
npm run receipts:worker
```

El worker requiere `RECEIPT_WORKER_DATABASE_URL` con la URL de PostgreSQL de la rama y las cuatro variables de almacenamiento mencionadas arriba. Configura `RECEIPT_INFERENCE_API_KEY` con el mismo valor que `INFERENCE_API_KEY` en local-inference. El worker conserva la carga en la cola si el servidor rechaza la clave. Lee variables del proceso, `.env.local` y `.env`. Usa `http://127.0.0.1:8765` como origen de inferencia. Podés cambiar el puerto con `RECEIPT_INFERENCE_URL`, que debe apuntar a loopback.

El worker descarga cada foto del bucket privado, llama a `POST /v1/receipts/extract` y guarda `tickets`, `items` y `adjustments` en `receipt_uploads.parse_result`. Los importes decimales conservan su representación como texto. El estado `saved` indica que el JSON quedó persistido en la carga privada. Las tablas de la demo siguen sirviendo los tickets existentes.

El worker reintenta fallas temporales con espera progresiva. Una reserva con vencimiento permite que otro proceso recupere una carga si el worker se interrumpe. La API alojada solo recibe fotos y consulta el estado. El worker local toma los trabajos pendientes desde PostgreSQL.
