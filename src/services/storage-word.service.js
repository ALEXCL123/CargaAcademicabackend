import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { fail, invalid, idOf } from './database.js';
import { previewWord } from './imported-schedule.service.js';
import { uploadPdf } from './documents.service.js';

const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const limit = 8 * 1024 * 1024;

const settings = () => {
  const { SUPABASE_URL: base, SUPABASE_SERVICE_KEY: key, SUPABASE_STORAGE_BUCKET: bucket, STORAGE_TICKET_SECRET: secret } = process.env;
  if (!base || !key || !bucket || !secret || secret.length < 32) fail(503, 'STORAGE_CONFIG', 'Almacenamiento temporal no configurado.');
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket)) {
    fail(503, 'STORAGE_CONFIG', 'Configuración del almacenamiento inválida.');
  }
  return { base: url.origin, key, bucket, secret };
};
const mac = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');
const call = async (path, options = {}) => {
  const { base, key } = settings();
  const response = await fetch(`${base}/storage/v1${path}`, { ...options, headers: { apikey: key, Authorization: `Bearer ${key}`, ...options.headers } });
  if (!response.ok) fail(502, 'STORAGE_ERROR', 'No se pudo acceder al almacenamiento temporal.');
  return response;
};

export const authorizeWord = async (req) => {
  const period = idOf(req.params.period);
  const { size, name, career } = req.body || {};
  if (!Number.isSafeInteger(size) || size < 1 || size > limit || typeof name !== 'string' || !/\.docx$/i.test(name)) invalid('Selecciona un Word válido de hasta 8 MB.');
  const careerId = idOf(career);
  const { bucket, secret, base } = settings();
  const path = `word/${randomUUID()}.docx`;
  const response = await call(`/object/upload/sign/${bucket}/${path}`, { method: 'POST' });
  const signed = await response.json();
  if (!signed.token || typeof signed.token !== 'string') fail(502, 'STORAGE_ERROR', 'No se pudo autorizar la subida.');
  const payload = Buffer.from(JSON.stringify({ period, career: careerId, user: req.operator.usuario, path, size, name: name.slice(0, 240), exp: Date.now() + 15 * 60 * 1000 })).toString('base64url');
  return { ticket: `${payload}.${mac(payload, secret)}`, uploadUrl: `${base}/storage/v1/object/upload/sign/${bucket}/${path}?token=${encodeURIComponent(signed.token)}`, contentType: wordType };
};

export const processWord = async (req) => {
  const { ticket } = req.body || {};
  const { secret, bucket } = settings();
  if (typeof ticket !== 'string' || ticket.length > 4096) invalid('Referencia de archivo inválida.');
  const [payload, signature, extra] = ticket.split('.');
  const expected = Buffer.from(mac(payload || '', secret));
  const received = Buffer.from(signature || '');
  if (extra || expected.length !== received.length || !timingSafeEqual(expected, received)) invalid('Referencia de archivo inválida.');
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { invalid('Referencia de archivo inválida.'); }
  if (data.user !== req.operator.usuario || data.period !== idOf(req.params.period) || data.exp < Date.now() || !/^word\/[0-9a-f-]{36}\.docx$/.test(data.path) || !Number.isSafeInteger(data.size) || data.size < 1 || data.size > limit) invalid('La referencia del archivo no corresponde a esta importación.');
  try {
    const response = await call(`/object/authenticated/${bucket}/${data.path}`);
    const contentLength = Number(response.headers.get('content-length'));
    if (contentLength && contentLength !== data.size) invalid('El tamaño del archivo no coincide.');
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > data.size || total > limit) invalid('El tamaño del archivo no coincide.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== data.size || bytes.subarray(0, 2).toString() !== 'PK') invalid('El archivo Word no es válido.');
    return await previewWord(data.period, bytes, data.name, data.career);
  } finally {
    try {
      await call(`/object/${bucket}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [data.path] }) });
    } catch {
      console.warn('No se pudo eliminar un archivo temporal; la limpieza programada lo retirará.');
    }
  }
};

export const authorizePdf = async (req) => {
  const document = idOf(req.params.id);
  const { size, name } = req.body || {};
  if (!Number.isSafeInteger(size) || size < 1 || size > 10 * 1024 * 1024 || typeof name !== 'string' || !/\.pdf$/i.test(name)) invalid('Selecciona un PDF válido de hasta 10 MB.');
  const { bucket, secret, base } = settings();
  const path = `pdf/${randomUUID()}.pdf`;
  const response = await call(`/object/upload/sign/${bucket}/${path}`, { method: 'POST' });
  const signed = await response.json();
  if (!signed.token || typeof signed.token !== 'string') fail(502, 'STORAGE_ERROR', 'No se pudo autorizar la subida.');
  const payload = Buffer.from(JSON.stringify({ document, user: req.operator.usuario, path, size, name: name.slice(0, 120), exp: Date.now() + 15 * 60 * 1000 })).toString('base64url');
  return { ticket: `${payload}.${mac(payload, secret)}`, uploadUrl: `${base}/storage/v1/object/upload/sign/${bucket}/${path}?token=${encodeURIComponent(signed.token)}`, contentType: 'application/pdf' };
};

export const processPdf = async (req) => {
  const { ticket } = req.body || {};
  const { secret, bucket } = settings();
  if (typeof ticket !== 'string' || ticket.length > 4096) invalid('Referencia de archivo inválida.');
  const [payload, signature, extra] = ticket.split('.');
  const expected = Buffer.from(mac(payload || '', secret));
  const received = Buffer.from(signature || '');
  if (extra || expected.length !== received.length || !timingSafeEqual(expected, received)) invalid('Referencia de archivo inválida.');
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { invalid('Referencia de archivo inválida.'); }
  if (data.user !== req.operator.usuario || data.document !== idOf(req.params.id) || data.exp < Date.now() || !/^pdf\/[0-9a-f-]{36}\.pdf$/.test(data.path) || !Number.isSafeInteger(data.size) || data.size < 1 || data.size > 10 * 1024 * 1024) invalid('La referencia del archivo no corresponde a este documento.');
  try {
    const response = await call(`/object/authenticated/${bucket}/${data.path}`);
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > data.size || total > 10 * 1024 * 1024) invalid('El tamaño del archivo no coincide.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== data.size) invalid('El tamaño del archivo no coincide.');
    return await uploadPdf(data.document, data.name, bytes);
  } finally {
    try {
      await call(`/object/${bucket}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [data.path] }) });
    } catch {
      console.warn('No se pudo eliminar un archivo temporal; la limpieza programada lo retirará.');
    }
  }
};

export const storeTemporaryDownload = async (bytes, mime, filename) => {
  const bucket = process.env.SUPABASE_DOWNLOAD_BUCKET;
  if (!bucket || !/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket)) fail(503, 'STORAGE_CONFIG', 'El almacenamiento de descargas no está configurado.');
  const path = `export/${randomUUID()}`;
  await call(`/object/${bucket}/${path}`, { method: 'POST', headers: { 'Content-Type': mime }, body: bytes });
  try {
    const signed = await (await call(`/object/sign/${bucket}/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 900 }),
    })).json();
    if (typeof signed.signedURL !== 'string' || !signed.signedURL.startsWith('/object/sign/')) fail(502, 'STORAGE_ERROR', 'No se pudo firmar la descarga.');
    const { base } = settings();
    return `${base}/storage/v1${signed.signedURL}&download=${encodeURIComponent(filename)}`;
  } catch (error) {
    await call(`/object/${bucket}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }) });
    throw error;
  }
};

export const cleanTemporaryFiles = async () => {
  const { bucket } = settings();
  const downloadBucket = process.env.SUPABASE_DOWNLOAD_BUCKET;
  if (!downloadBucket || !/^[a-z0-9][a-z0-9-]{2,62}$/.test(downloadBucket) || downloadBucket === bucket) fail(503, 'STORAGE_CONFIG', 'El almacenamiento de descargas no está configurado.');
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const [currentBucket, prefix] of [[bucket, 'word'], [bucket, 'pdf'], [downloadBucket, 'export']]) {
    const response = await call(`/object/list/${currentBucket}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'created_at', order: 'asc' } }) });
    const items = await response.json();
    if (!Array.isArray(items)) fail(502, 'STORAGE_ERROR', 'No se pudo revisar el almacenamiento temporal.');
    const expired = items.filter(item => item.id && /^[0-9a-f-]{36}(?:\.docx|\.pdf)?$/.test(item.name) && Number.isFinite(Date.parse(item.created_at)) && Date.parse(item.created_at) < cutoff).map(item => `${prefix}/${item.name}`);
    if (expired.length) {
      await call(`/object/${currentBucket}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: expired }) });
      removed += expired.length;
    }
  }
  return removed;
};
