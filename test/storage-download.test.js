import test from 'node:test';
import assert from 'node:assert/strict';
import { storeTemporaryDownload, cleanTemporaryFiles } from '../src/services/storage-word.service.js';
import request from 'supertest';
import app from '../src/app.js';

test('limpieza programada rechaza solicitudes sin autorización', async () => {
  process.env.CRON_SECRET='secreto-de-prueba-con-mas-de-32-caracteres';
  assert.equal((await request(app).get('/api/internal/storage-cleanup')).status,401);
  assert.equal((await request(app).get('/api/internal/storage-cleanup').set('Authorization','Bearer incorrecto')).status,401);
});

test('descargas privadas se firman y limpieza solo elimina temporales vencidos', async () => {
  process.env.SUPABASE_URL='https://storage.example.com';
  process.env.SUPABASE_SERVICE_KEY='clave-prueba';
  process.env.SUPABASE_STORAGE_BUCKET='daecp-word-temporal';
  process.env.SUPABASE_DOWNLOAD_BUCKET='daecp-descargas-temporal';
  process.env.STORAGE_TICKET_SECRET='secreto-de-prueba-con-mas-de-32-caracteres';
  const original=globalThis.fetch;
  const removed=[];
  globalThis.fetch=async (url, options={}) => {
    if (options.method==='DELETE') { removed.push(...JSON.parse(options.body).prefixes); return Response.json({}); }
    if (url.includes('/object/sign/')) return Response.json({signedURL:'/object/sign/daecp-descargas-temporal/export/a?token=prueba'});
    if (url.includes('/object/list/')) return Response.json([
      {id:'1',name:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf',created_at:'2020-01-01T00:00:00Z'},
      {id:'2',name:'documento-permanente.pdf',created_at:'2020-01-01T00:00:00Z'},
      {id:'3',name:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.pdf',created_at:new Date().toISOString()},
    ]);
    return Response.json({});
  };
  try {
    const url=await storeTemporaryDownload(Buffer.from('pdf'), 'application/pdf', 'horario.pdf');
    assert.match(url,/^https:\/\/storage\.example\.com\/storage\/v1\/object\/sign\//);
    assert.match(url,/download=horario.pdf/);
    assert.equal(await cleanTemporaryFiles(),3);
    assert.deepEqual(removed,['word/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf','pdf/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf','export/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf']);
  } finally { globalThis.fetch=original; }
});
