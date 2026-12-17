import { HttpError } from '../utils/HttpError.js';

export const notFound = (req, res, next) => {
  next(new HttpError(404, 'NOT_FOUND', 'La ruta solicitada no existe.'));
};

const diagnostic = (error) => {
  const knownCodes = new Set(['28P01', '28000', '42P01', '3F000', '42703', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID']);
  const knownNames = new Set(['Error', 'SequelizeConnectionError', 'SequelizeConnectionRefusedError', 'SequelizeAccessDeniedError', 'SequelizeHostNotFoundError', 'SequelizeHostNotReachableError', 'SequelizeConnectionTimedOutError', 'SequelizeDatabaseError', 'SequelizeConnectionAcquireTimeoutError']);
  const detail = (item) => {
    if (!item || typeof item !== 'object') return null;
    const code = knownCodes.has(item.code) ? item.code : null;
    const name = knownNames.has(item.name) ? item.name : 'Error';
    let message = 'Error interno; detalles sensibles omitidos.';
    if (code === '28P01' || code === '28000') message = 'Autenticación PostgreSQL rechazada.';
    else if (['42P01', '3F000', '42703'].includes(code)) message = 'Falta una tabla, esquema o columna en PostgreSQL.';
    else if (code && /CERT|ISSUER|SIGNATURE/.test(code)) message = 'Falló la verificación TLS del servidor PostgreSQL.';
    else if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) message = 'Falló la conexión con PostgreSQL.';
    return { name, code, message };
  };
  return { error: detail(error), cause: detail(error?.original ?? error?.parent ?? error?.cause) };
};
export const errorHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);

  const originalError = error;
  const pg = error.original?.code;
  if (pg === '23505') error = new HttpError(409, 'DUPLICATE', 'Ya existe un registro con esos datos.');
  if (pg === '23503') error = new HttpError(409, 'REFERENCE_CONFLICT', 'El registro está vinculado a otros datos o la referencia seleccionada no existe.');
  if (pg === '23P01') error = new HttpError(409, 'SCHEDULE_OVERLAP', 'El grupo, docente o ambiente ya está ocupado.');
  if (['23514','22003','22P02'].includes(pg)) error = new HttpError(422, 'INVALID_DATA', 'Revisa los datos y las referencias seleccionadas.');
  if (pg === '42P01' || pg === '3F000') error = new HttpError(503, 'SCHEMA_REQUIRED', 'Ejecuta las migraciones del backend para preparar la base.');
  const isPublic = error instanceof HttpError;
  const isInvalidJson = error.type === 'entity.parse.failed';
  const isTooLarge = error.type === 'entity.too.large';
  const status = isPublic ? error.status : isInvalidJson ? 400 : isTooLarge ? 413 : 500;
  const code = isPublic ? error.code : isInvalidJson ? 'INVALID_JSON' : isTooLarge ? 'BODY_TOO_LARGE' : 'INTERNAL_ERROR';
  const message = isPublic
    ? error.message
    : isInvalidJson
      ? 'El cuerpo de la solicitud no contiene un JSON válido.'
      : isTooLarge
        ? 'La solicitud supera el tamaño permitido.'
        : 'Ocurrió un error interno en el servidor.';

  // Nunca registrar el objeto de error: puede contener credenciales del driver.
  if (status >= 500) console.error(`[API] ${code}`, diagnostic(originalError));

  return res.status(status).json({
    ok: false,
    code,
    message,
    timestamp: new Date().toISOString(),
  });
};
