import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeWord, processWord } from '../src/services/storage-word.service.js';

test('Word temporal firma la subida, vincula usuario y periodo y limpia archivos inválidos', async () => {
  process.env.SUPABASE_URL = 'https://storage.example.com';
  process.env.SUPABASE_SERVICE_KEY = 'clave-de-prueba';
  process.env.SUPABASE_STORAGE_BUCKET = 'daecp-word-temporal';
  process.env.STORAGE_TICKET_SECRET = 'secreto-de-prueba-con-mas-de-32-caracteres';
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET' });
    if (options.method === 'POST') return Response.json({ token: 'firma-prueba' });
    if (options.method === 'DELETE') return Response.json({});
    return new Response('abcd', { headers: { 'content-length': '4' } });
  };
  try {
    const req = { params: { period: '3' }, operator: { usuario: 'usuario' }, body: { name: 'horario.docx', size: 4, career: '2' } };
    const signed = await authorizeWord(req);
    assert.match(signed.uploadUrl, /^https:\/\/storage\.example\.com\/storage\/v1\/object\/upload\/sign\//);
    await assert.rejects(processWord({ ...req, operator: { usuario: 'otro' }, body: { ticket: signed.ticket } }));
    assert.equal(calls.length, 1);
    await assert.rejects(processWord({ ...req, body: { ticket: signed.ticket } }));
    assert.equal(calls.at(-1).method, 'DELETE');
  } finally { globalThis.fetch = original; }
});
