# Nenúfares en el Jardín

Tienda React + Vite y API Node.js/Express con PostgreSQL. El servidor publica también el frontend en producción. El código desplegado en Render está en la rama `render-postgres`.

## Ejecutar con Docker (entorno de entrega y evaluación)

Requisitos: Git, Docker Engine o Docker Desktop y Docker Compose v2.

```bash
git clone --branch render-postgres https://github.com/Yimpi03/Nenufares-en-el-jardin.
cd Nenufares-en-el-jardin.
```

Crea un archivo `.env` en la raíz del proyecto con una contraseña **exclusiva para la base de datos local**. Ejemplo de estructura (sustituye el valor por una contraseña propia):

```dotenv
POSTGRES_PASSWORD=CAMBIA_ESTA_CONTRASENA_LOCAL
```

Inicia los contenedores:

```bash
docker compose up -d --build --wait
docker compose ps
```

- Tienda: http://localhost:4000
- Verificación de API y PostgreSQL: http://localhost:4000/api/health
- El contenedor `app` ejecuta Express y sirve el frontend compilado de React.
- El contenedor `db` ejecuta PostgreSQL 18 en una red interna; no expone su puerto al equipo anfitrión.
- El volumen `postgres_data` conserva los datos entre reinicios.
- El contenedor de aplicación se ejecuta sin privilegios de administrador.

Consulta los registros con `docker compose logs -f app` y detén los servicios con `docker compose down`. No uses `down -v` si deseas conservar los datos.

Para las pruebas locales, las credenciales de correo y pagos no se incluyen. La base de datos de Docker está aislada de la base de datos de producción. Nunca copies las credenciales de Render al entorno de evaluación.

La configuración Docker es independiente del despliegue existente en Render, que continúa utilizando el entorno nativo de Node.js.

## Ejecutar localmente

```bash
npm ci
npm --prefix Backend ci
```

Copia `Backend/.env.example` a `Backend/.env` y configura tu PostgreSQL local. El archivo `.env` no se publica. Inicia el backend y el frontend en dos terminales:

```bash
npm --prefix Backend run dev
npm run dev
```

Abre la URL de Vite (normalmente http://localhost:5173). No uses `ng serve`: el frontend es React. `/api/health` verifica PostgreSQL. El esquema se actualiza automáticamente de forma aditiva al iniciar; no se borran usuarios, productos ni pedidos.

## Administración

Registra tu cuenta y, desde una terminal con acceso a la base correcta, ejecuta `npm --prefix Backend run admin -- correo@ejemplo.com`. El script solo promueve una cuenta existente; nunca solicita publicar contraseñas. En el panel encontrarás productos, descuentos, galería, paquetes, clientes, tarifas de envío, contacto/políticas, pedidos y control de entradas QR.

Consulta [Operación, pagos y envíos](docs/COMERCIO.md) antes de habilitar ventas.

## Verificación

```bash
npm run lint
npm test
npm run build
```

La prueba usa PostgreSQL embebido (PGlite) en memoria. No usa ni cambia tu base local o de Render. Verifica migraciones, consentimiento, autorización, descuentos, tarifas, stock, idempotencia, QR y pagos con respuestas simuladas de Mercado Pago. No realiza cobros reales.

## Render

- Rama: `render-postgres`; directorio raíz vacío.
- Build: `npm ci && npm run build && npm --prefix Backend ci`.
- Start: `node Backend/index.js`.
- Variables: `NODE_ENV=production` y `DATABASE_URL` interna de Render Postgres, en la misma región.
- `RENDER_EXTERNAL_URL` y `PORT` son provistas por Render.
- Para pagos, configura las credenciales privadas indicadas en `docs/COMERCIO.md`.

Los datos de PostgreSQL local y Render son independientes. Subir código no copia clientes ni contraseñas entre bases.
