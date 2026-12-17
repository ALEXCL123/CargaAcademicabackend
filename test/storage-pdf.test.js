import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizePdf, processPdf } from '../src/services/storage-word.service.js';

test('PDF temporal se vincula al usuario y documento y limpia el archivo inválido', async () => {
  process.env.SUPABASE_URL = 'https://storage.example.com';
  process.env.SUPABASE_SERVICE_KEY = 'clave-de-prueba';
  process.env.SUPABASE_STORAGE_BUCKET = 'daecp-word-temporal';
  process.env.STORAGE_TICKET_SECRET = 'secreto-de-prueba-con-mas-de-32-caracteres';
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push(options.method || 'GET');
    if (options.method === 'POST') return Response.json({ token: 'firma-prueba' });
    if (options.method === 'DELETE') return Response.json({});
    return new Response('abcd');
  };
  try {
    const req = { params: { id: '7' }, operator: { usuario: 'usuario' }, body: { name: 'documento.pdf', size: 4 } };
    const signed = await authorizePdf(req);
    await assert.rejects(processPdf({ ...req, operator: { usuario: 'otra-persona' }, body: { ticket: signed.ticket } }));
    await assert.rejects(processPdf({ ...req, params: { id: '8' }, body: { ticket: signed.ticket } }));
    assert.equal(calls.length, 1);
    await assert.rejects(processPdf({ ...req, body: { ticket: signed.ticket } }));
    assert.equal(calls.at(-1), 'DELETE');
  } finally { globalThis.fetch = original; }
});
