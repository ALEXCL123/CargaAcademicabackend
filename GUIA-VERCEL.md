# Configuración manual para Vercel y Supabase

## Base de datos y almacenamiento

Revisa y ejecuta manualmente `migrations/034_controles_compartidos.sql` en la base migrada, después de comprobar que las migraciones anteriores estén aplicadas. Antes de desplegar, revisa y ejecuta `scripts/crear-bucket-word.sql` en Supabase para crear dos buckets privados. Si alguno ya existe, revisa sus propiedades y adapta el SQL para evitar un conflicto.

El bucket `daecp-word-temporal` admite Word y PDF de hasta 10 MB. El servidor conserva el límite de 8 MB para Word, de 10 MB para PDF y de 2 MB para PDF de resoluciones. El bucket `daecp-descargas-temporal` contiene exportaciones temporales privadas. La configuración global de tamaño de Storage debe admitir el tamaño máximo de los reportes.

## Backend de Vercel

Importa el repositorio backend con directorio raíz del repositorio, framework Express y Node 22 compatible. Vercel detecta `src/app.js`; deja el comando de construcción y el directorio de salida sin configurar. `vercel.json` declara el worker y una tarea diaria a las 03:00 UTC.

Configura en el backend `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL=true` y `DB_SSL_CA` con la conexión y el certificado oficiales de Supabase. Usa el pool de transacciones de Supabase apropiado para serverless. Configura `FRONTEND_URL` con el origen HTTPS definitivo del frontend. `NODE_ENV` debe ser `production` y `SCHEDULE_TIMEOUT_MS` es opcional, hasta 15000 ms.

Configura `SUPABASE_URL` con el origen del proyecto y `SUPABASE_SERVICE_KEY` con la clave privilegiada de servidor. Configura `SUPABASE_STORAGE_BUCKET=daecp-word-temporal`, `SUPABASE_DOWNLOAD_BUCKET=daecp-descargas-temporal`, `STORAGE_TICKET_SECRET` y `CRON_SECRET`. Los dos secretos deben ser aleatorios y tener al menos 32 caracteres. Mantén todas las credenciales únicamente en el backend.

Vercel invoca `/api/internal/storage-cleanup` con `Authorization: Bearer <CRON_SECRET>`. La tarea elimina objetos temporales con más de 24 horas de los prefijos `word/`, `pdf/` y `export/` en los buckets temporales. Las URLs de descarga vencen a los 15 minutos. Revisa el historial de la tarea en Vercel, especialmente en el plan gratuito, donde la ejecución diaria puede retrasarse.

## Frontend de Vercel

Importa el repositorio frontend con directorio raíz del repositorio, framework Vite, Node 22 compatible, construcción `npm run build` y salida `dist`. Configura `DAECP_BACKEND_ORIGIN` con la URL HTTPS del backend sin ruta. La configuración `vercel.mjs` reescribe `/api` al backend y otras rutas a `index.html`. En producción omite `VITE_API_URL` o usa `/api`. Las subidas de Word y PDF utilizan Storage en producción. Para probarlas en desarrollo, configura `VITE_STORAGE_UPLOADS=true`.

Publica primero el backend, configura su URL en el frontend y publica el frontend. Después configura `FRONTEND_URL` en el backend con la URL definitiva del frontend y vuelve a desplegar el backend. Comprueba login, cierre y recarga, subidas Word y PDF, descargas mayores de 4.5 MB, ejecución de la tarea de limpieza y empaquetado del worker. Las pruebas con Storage simulado no verifican la cuenta real de Supabase ni el comportamiento de Vercel.
