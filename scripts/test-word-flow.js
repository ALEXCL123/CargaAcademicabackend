import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { readdir, readFile } from 'node:fs/promises';
import { Sequelize } from 'sequelize';
import request from 'supertest';
import { test } from 'node:test';
import { env } from '../src/config/env.js';
import { makeWord } from '../test/fixtures/word.js';
import { parseWordSchedule } from '../src/services/word-schedule.parser.js';

const configuredDb = { ...env.db };
const name = 'carga_word_' + randomBytes(5).toString('hex');
const admin = new Sequelize(configuredDb.name,configuredDb.user,configuredDb.password,{
  host:configuredDb.host,port:configuredDb.port,dialect:'postgres',logging:false,
});
await admin.query(`CREATE DATABASE "${name}"`);
await admin.close();
env.db.name = name;

const { default:db } = await import('../src/config/db.js');
const { migrate } = await import('./migrate.js');
const { default:app } = await import('../src/app.js');
const { initializeOperator } = await import('../src/services/auth.service.js');
const api = request.agent(app);
const secret = randomBytes(18).toString('base64url');
const check = async (pending,status) => {
  const response = await pending;
  assert.equal(response.status,status,JSON.stringify(response.body));
  return response.body;
};
const post = (url,body,status=201) => check(api.post('/api'+url).send(body),status);
const get = (url) => check(api.get('/api'+url),200);
const put = (url,body,status=200) => check(api.put('/api'+url).send(body),status);
const del = (url,body={},status=204) => check(api.delete('/api'+url).send(body),status);

test('flujo Word: importa sin duplicar, fija horarios, asigna manualmente y genera carga al finalizar',async t=>{
  t.after(async()=>{
    await db.close();
    const cleanup = new Sequelize(configuredDb.name,configuredDb.user,configuredDb.password,{
      host:configuredDb.host,port:configuredDb.port,dialect:'postgres',logging:false,
    });
    try {
      await cleanup.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()',{bind:[name]});
      await cleanup.query(`DROP DATABASE IF EXISTS "${name}"`);
    } finally { await cleanup.close(); }
  });

  await db.query(await readFile(new URL('../migrations/001_esquema.sql',import.meta.url),'utf8'));
  await migrate(db);
  await migrate(db);
  await initializeOperator('operador_word_test',secret,'Operador Word test');
  await check(api.post('/api/auth/login').send({usuario:'operador_word_test',password:secret}),200);
  await t.test('el perfil persiste y el cambio de contrasena revoca todas las sesiones',async()=>{
    const anonymous=request(app);
    const secondSession=request.agent(app);
    const creds={usuario:'operador_word_test',password:secret};
    const nextProfile={usuario:'operador_actualizado',nombre_completo:'Operador actualizado'};
    const renewed=randomBytes(18).toString('base64url');
    const first=await check(secondSession.post('/api/auth/login').send(creds),200);
    assert.deepEqual(first,{usuario:creds.usuario,nombre_completo:'Operador Word test'});

    await check(anonymous.put('/api/auth/me').send(nextProfile),401);
    await check(anonymous.put('/api/auth/me/password').send({actual:secret,nueva:renewed,confirmacion:renewed}),401);
    await put('/auth/me',{...nextProfile,usuario:'x'},422);

    // El esquema productivo contempla un operador. En esta base temporal se prueba el conflicto con otro usuario.
    await db.query('ALTER TABLE public.usuario DROP CONSTRAINT usuario_id_check');
    try {
      await db.query(`INSERT INTO public.usuario(id,nombre_usuario,nombre_completo,password_hash,activo)
        SELECT 2,'usuario_ocupado','Otra cuenta',password_hash,false FROM public.usuario WHERE id=1`);
      const duplicate=await put('/auth/me',{...nextProfile,usuario:'usuario_ocupado'},409);
      assert.equal(duplicate.code,'USERNAME_TAKEN');
      assert.deepEqual(await put('/auth/me',{...nextProfile,id:2,rol:'otro'}),nextProfile);
      const [[other]]=await db.query('SELECT nombre_usuario,nombre_completo FROM public.usuario WHERE id=2');
      assert.deepEqual(other,{nombre_usuario:'usuario_ocupado',nombre_completo:'Otra cuenta'});
    } finally {
      await db.query('DELETE FROM public.usuario WHERE id=2');
      await db.query('ALTER TABLE public.usuario ADD CONSTRAINT usuario_id_check CHECK (id=1)');
    }
    assert.deepEqual(await get('/auth/me'),nextProfile);
    await post('/auth/logout',{},204);
    assert.deepEqual(await post('/auth/login',{usuario:nextProfile.usuario,password:secret},200),nextProfile);
    assert.deepEqual(await get('/auth/me'),nextProfile);

    const change={actual:secret,nueva:renewed,confirmacion:renewed};
    await put('/auth/me/password',{...change,actual:'incorrecta'},422);
    await put('/auth/me/password',{...change,confirmacion:'otra'},422);
    await put('/auth/me/password',{...change,nueva:'corta',confirmacion:'corta'},422);
    await put('/auth/me/password',{actual:secret,nueva:secret,confirmacion:secret},422);
    await check(secondSession.get('/api/auth/me'),200);
    const rotated=await api.put('/api/auth/me/password').send(change);
    assert.equal(rotated.status,204);
    assert.match(rotated.headers['set-cookie'][0],/^carga_sesion=;/);
    const [[account]]=await db.query('SELECT password_hash FROM public.usuario WHERE id=1');
    assert.match(account.password_hash,/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    assert.deepEqual((await db.query('SELECT count(*)::int AS total FROM public.usuario_sesion WHERE usuario_id=1'))[0],[{total:0}]);
    await check(secondSession.get('/api/auth/me'),401);
    await check(api.get('/api/auth/me'),401);
    await post('/auth/login',{usuario:nextProfile.usuario,password:secret},401);
    assert.deepEqual(await post('/auth/login',{usuario:nextProfile.usuario,password:renewed},200),nextProfile);
  });


  const period = await post('/periodos',{nombre:'2088-I'});
  const base='/periodos/'+period.id;
  const careers=(await get('/catalogos/carreras')).items;
  const eiib=careers.find(item=>item.codigo==='EIIB');
  assert.ok(eiib,'Debe existir la carrera Educación Inicial.');
  // Este recorrido intencionalmente no registra asignaturas, grupos, ofertas ni aulas:
  // el Word debe bastar como fuente de datos académicos y bloques horarios.
  const fixed=await post(base+'/personal',{nombres:'Dr. Fijo',apellidos:'Prueba',tipo:'NOMBRADO',jornada:40,
    situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
  const contractedProfile={nombres:'Mg. Disponible',apellidos:'Prueba',tipo:'CONTRATADO',condicion:'C 3 Hrs',jornada:2,
    situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id};
  const candidate=await post(base+'/personal',contractedProfile);
  const changeContract=jornada=>put(base+'/personal/'+candidate.persona.id,{...contractedProfile,condicion:'C '+jornada+' Hrs'});
  assert.equal((await get(base+'/carga')).ofertas.length,0);

  // Dos importaciones distintas en el mismo semestre: borrar una debe dejar intacta la otra.
  const temporaryUpload=word=>api.post('/api'+base+'/importaciones/word?carrera_id='+eiib.id)
    .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    .set('X-Filename','horario-temporal.docx').send(word);
  const temporaryA=await check(temporaryUpload(await makeWord('importacion-a')),200);
  const temporaryB=await check(temporaryUpload(await makeWord('importacion-b')),200);
  assert.notEqual(String(temporaryA.id),String(temporaryB.id));
  await del(base+'/importaciones/'+temporaryA.id);
  const remaining=await get(base+'/importaciones');
  assert.equal(remaining.length,1);
  assert.equal(String(remaining[0].id),String(temporaryB.id));
  assert.equal((await get(base+'/importaciones/'+temporaryB.id)).unidades.length,4);
  await del(base+'/importaciones/'+temporaryB.id);
  assert.equal((await get(base+'/importaciones')).length,0);

  const word=await makeWord();
  const upload=()=>api.post('/api'+base+'/importaciones/word?carrera_id='+eiib.id)
    .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    .set('X-Filename','horario-prueba.docx').send(word);
  const preview=await check(upload(),200);
  assert.equal(preview.confirmado,false);
  const listedImports=await get(base+'/importaciones');
  assert.equal(String(listedImports[0].carrera_id),String(eiib.id),'La lista de importaciones debe identificar la escuela profesional.');
  assert.equal(listedImports[0].carrera_nombre,eiib.nombre);
  assert.equal((await check(upload(),200)).id,preview.id,'El mismo Word no debe duplicarse en el período.');
  const imported=await post(base+'/importaciones/'+preview.id+'/confirmar',{},200);
  const matterFor=code=>imported.materias.find(item=>item.origen.codigo===code);
  assert.equal(matterFor('TST1').estado,'FIJO');
  assert.equal(matterFor('TST2').estado,'PENDIENTE');
  const originalSlots=imported.sesiones.map(s=>[s.dia,s.hora_inicio,s.hora_fin,s.aula_referencia]);
  assert.ok(imported.sesiones.some(s=>s.aula_referencia==='TEST-301'),
    'Debe conservar el aula del Word aunque no exista en el catálogo.');
  assert.ok(imported.materias.every(item=>item.grupo_importado_id),
    'Debe crear grupos normalizados sin requerir un grupo de catálogo.');
  assert.ok(imported.materias.filter(item=>item.tipo==='CLASE').every(item=>item.asignaturas.length===1),
    'Debe guardar cada asignatura del Word en la entidad normalizada.');
  const fixedSession=imported.sesiones.find(s=>s.materia_importada_id===matterFor('TST1').id);
  await assert.rejects(db.query('UPDATE public.horario_materia SET docente_id=$2 WHERE id=$1',
    {bind:[matterFor('TST1').id,candidate.persona.id]}),error=>error.original?.code==='55000'||error.parent?.code==='55000');
  await assert.rejects(db.query("UPDATE public.sesion_horario SET hora_inicio=hora_inicio+interval '1 hour' WHERE id=$1",
    {bind:[fixedSession.id]}),error=>error.original?.code==='55000'||error.parent?.code==='55000');
  assert.equal(matterFor('TST1').docente_tipo,'NOMBRADO');
  const endpoint=matter=>base+'/materias-importadas/'+matter.id+'/docente';
  const validate=(matter,docente_id,status=200)=>post(endpoint(matter)+'/validar',{docente_id},status);
  const confirm=(matter,docente_id,validation,status=200)=>put(endpoint(matter),{
    docente_id,docente_anterior_id:validation.docente_anterior_id,confirmar:true,
  },status);
  const fixedMatter=matterFor('TST1');
  await put(endpoint(fixedMatter),{docente_id:candidate.persona.id},422);
  const replacement=await validate(fixedMatter,candidate.persona.id);
  assert.equal(replacement.docente_anterior_id,fixed.persona.id);
  assert.equal((await get(base+'/importaciones/'+preview.id)).materias.find(m=>m.id===fixedMatter.id).docente_id,fixed.persona.id);
  const replaced=await confirm(fixedMatter,candidate.persona.id,replacement);
  const replacedMatter=replaced.materias.find(m=>m.id===fixedMatter.id);
  assert.equal(replacedMatter.estado,'ASIGNADO');
  assert.equal(replacedMatter.grupo_importado_id,fixedMatter.grupo_importado_id);
  assert.ok(replaced.sesiones.filter(t=>t.materia_importada_id===fixedMatter.id).every(t=>t.docente_id===candidate.persona.id));
  assert.deepEqual(replaced.sesiones.map(t=>[t.dia,t.hora_inicio,t.hora_fin,t.aula_referencia]),originalSlots);
  await confirm(fixedMatter,fixed.persona.id,await validate(fixedMatter,fixed.persona.id));
  await confirm(fixedMatter,candidate.persona.id,{docente_anterior_id:candidate.persona.id},409);

  const archive=await JSZip.loadAsync(word);
  const document=await archive.file('word/document.xml').async('string');
  archive.file('word/document.xml',document.replaceAll('TST','TSA').replaceAll('Dr. Fijo Prueba','').replace('TUTORÍA',''));
  const overlap=await check(temporaryUpload(await archive.generateAsync({type:'nodebuffer'})),200);
  const conflictingImport=await post(base+'/importaciones/'+overlap.id+'/confirmar',{},200);
  const overlappingMatter=conflictingImport.materias.find(m=>m.origen.codigo==='TSA2');
  const existing=await validate(overlappingMatter,candidate.persona.id,409);
  assert.match(existing.message,/cruce de grupo/);
  assert.match(existing.message,/cruce de aula/);
  await del(base+'/importaciones/'+overlap.id);

  const candidates=await get(base+'/materias-importadas/'+matterFor('TST2').id+'/candidatos');
  assert.equal(candidates.find(item=>item.id===candidate.persona.id).disponible,true);
  const assign=(matter,body,status=200)=>put(base+'/materias-importadas/'+matter.id+'/docente',body,status);
  await assign(matterFor('TST2'),{docente_id:candidate.persona.id},422);
  await confirm(matterFor('TST2'),candidate.persona.id,await validate(matterFor('TST2'),candidate.persona.id));
  const secondCandidates=await get(base+'/materias-importadas/'+matterFor('TST4').id+'/candidatos');
  const secondCandidate=secondCandidates.find(item=>item.id===candidate.persona.id);
  assert.equal(secondCandidate.horas_asignadas,2);
  assert.equal(secondCandidate.horas_disponibles,1);
  assert.equal(secondCandidate.horas,4);
  assert.equal(secondCandidate.disponible,false);
  const excess=await validate(matterFor('TST4'),candidate.persona.id,409);
  assert.match(JSON.stringify(excess),/máximo contratado/);
  await changeContract(4);
  const atMinimum=(await get(base+'/materias-importadas/'+matterFor('TST4').id+'/candidatos'))
    .find(item=>item.id===candidate.persona.id);
  assert.equal(atMinimum.minimo,2);
  assert.equal(atMinimum.horas_asignadas,2);
  assert.equal(atMinimum.disponible,true);
  const fourthValidation=await validate(matterFor('TST4'),candidate.persona.id);
  await changeContract(3);
  const stale=await confirm(matterFor('TST4'),candidate.persona.id,fourthValidation,409);
  assert.match(stale.message,/máximo contratado/);
  assert.equal((await get(base+'/importaciones/'+preview.id)).materias.find(m=>m.id===matterFor('TST4').id).estado,'PENDIENTE');
  await changeContract(4);
  await confirm(matterFor('TST4'),candidate.persona.id,await validate(matterFor('TST4'),candidate.persona.id));
  const alreadyAssigned=(await get(base+'/materias-importadas/'+matterFor('TST4').id+'/candidatos'))
    .find(item=>item.id===candidate.persona.id);
  assert.equal(alreadyAssigned.horas,4);
  assert.equal(alreadyAssigned.disponible,true);
  await changeContract(10);
  const insufficient=await post(base+'/horario-importado/finalizar',{},409);
  assert.match(JSON.stringify(insufficient),/conflictos/);
  await changeContract(4);
  const reviewed=await get(base+'/importaciones/'+preview.id);
  assert.deepEqual(reviewed.sesiones.map(s=>[s.dia,s.hora_inicio,s.hora_fin,s.aula_referencia]),originalSlots,
    'Asignar docentes no debe mover días, horas ni aulas.');
  assert.equal(reviewed.materias.find(item=>item.id===matterFor('TST2').id).estado,'ASIGNADO');
  await post(base+'/horario-importado/finalizar',{},200);
  await assert.rejects(db.query('UPDATE public.horario_materia SET docente_id=$2 WHERE id=$1',
    {bind:[matterFor('TST2').id,fixed.persona.id]}),error=>error.original?.code==='55000'||error.parent?.code==='55000');
  await assign(matterFor('TST2'),{docente_id:null},409);
  const generated=await post(base+'/horario-importado/generar-carga',{},200);
  assert.equal(generated.carga_generada,true);
  assert.equal(generated.asignaciones.length,3);
  assert.deepEqual((await post(base+'/horario-importado/generar-carga',{},200)).asignaciones,generated.asignaciones,
    'Generar carga debe ser idempotente.');
  const load=await get(base+'/carga');
  assert.equal(load.flujo_horario.estado,'FINALIZADO');
  assert.equal(load.flujo_horario.carga_generada,true);
  const contractedLoad=load.docentes.find(item=>item.docente_id===candidate.persona.id);
  assert.equal(contractedLoad.horas_asignadas,4);
  assert.equal(contractedLoad.minimo,2);
  assert.equal(contractedLoad.maximo,4);
  assert.equal(contractedLoad.estado_carga,'COMPLETA');
  await changeContract(10);
  const incomplete=await post(base+'/carga-completa',{},409);
  assert.match(JSON.stringify(incomplete),/Faltan 1 h para el mínimo contratado/);
  await changeContract(4);
  assert.equal((await post(base+'/carga-completa',{},200)).carga_completa,true);
  assert.equal(load.docentes.find(item=>item.docente_id===fixed.persona.id).horas_asignadas,2);

  await del(base+'/importaciones/'+preview.id,{},409);
  assert.equal((await get(base+'/importaciones')).length,1,'Sin confirmación especial la importación finalizada debe conservarse.');
  await del(base+'/importaciones/'+preview.id,{confirmar_finalizado:true});
  assert.equal((await get(base+'/importaciones')).length,0);
  const cleanupState=await db.query(`SELECT p.horario_estado,
    (SELECT count(*)::int FROM public.asignacion_carga a WHERE a.periodo_id=p.id) asignaciones,
    (SELECT count(*)::int FROM public.sesion_horario s WHERE s.periodo_id=p.id) sesiones,
    (SELECT count(*)::int FROM public.carga_horario_generada c WHERE c.periodo_id=p.id) cargas_generadas,
    (SELECT count(*)::int FROM public.docente) docentes
    FROM public.periodo_academico p WHERE p.id=$1`,{bind:[period.id]});
  assert.equal(cleanupState[0][0].horario_estado,'BORRADOR');
  assert.equal(cleanupState[0][0].asignaciones,0);
  assert.equal(cleanupState[0][0].sesiones,0);
  assert.equal(cleanupState[0][0].cargas_generadas,0);
  assert.equal(cleanupState[0][0].docentes,2,'Eliminar una importación no debe borrar docentes.');

  // Limpieza semestral: conserva a la persona global y su ficha en el período posterior.
  const oldPeriod=await post('/periodos',{nombre:'2026-II'});
  const nextPeriod=await post('/periodos',{nombre:'2027-I'});
  const profile={nombres:'Dr. Fijo',apellidos:'Prueba',tipo:'NOMBRADO',jornada:40,
    situacion:'DOCENCIA',carrera_referencia_id:eiib.id};
  await put('/periodos/'+oldPeriod.id+'/personal/'+fixed.persona.id,profile);
  await put('/periodos/'+nextPeriod.id+'/personal/'+fixed.persona.id,profile);
  await t.test('AEI24 en EIIB 2026-II admite asignacion manual sin especialidades',async()=>{
    const term='/periodos/'+oldPeriod.id;
    await post(term+'/activar',{},200);
    const planned=await post('/catalogos/planes',{carrera_id:eiib.id,codigo:'PLAN-AEI24',nombre:'Plan EIIB de prueba',anio:2026});
    const course=await post('/catalogos/asignaturas/ficha',{periodo_id:oldPeriod.id,carrera_id:eiib.id,plan:planned.codigo,
      codigo:'AEI24',nombre:'Lenguaje',ciclo:2,creditos:3,teoria:2,practica:2,laboratorio:0,ofertada:false});

    const simple={nombres:'Docente por completar',tipo:'CONTRATADO',reutilizar_existente:true};
    const contracted=await post(term+'/personal',{...simple,condicion:'C 32 Hrs',codigo_personal:'CP-042'});
    assert.equal(contracted.ficha.jornada,null);
    assert.equal(contracted.ficha.carrera_reporte_id,null);
    const sameContract=await post(term+'/personal',simple);
    assert.equal(sameContract.ficha.id,contracted.ficha.id);
    assert.equal(sameContract.ficha.condicion,'C 32 Hrs');
    const edited=await put(term+'/personal/'+contracted.persona.id,{...simple,condicion:'C 24 Hrs'});
    assert.equal(edited.ficha.codigo_personal,'CP-042');
    const reloaded=(await get(term+'/carga')).docentes.find(d=>d.docente_id===contracted.persona.id);
    assert.equal(reloaded.condicion,'C 24 Hrs');
    assert.equal(reloaded.codigo_personal,'CP-042');

    const externalCatalog='/catalogos/docentes-externos';
    const departments=(await get('/catalogos/departamentos?ambito=externo')).items;
    const origin=departments.find(d=>d.nombre.startsWith('Ciencias'));
    const external={nombres:'Docente externo por completar',departamento_id:origin.id,
      periodo_id:oldPeriod.id,reutilizar_existente:true};
    const pending=await post(externalCatalog,external);
    assert.equal(pending.carrera_id,null);
    const sameExternal=await post(externalCatalog,{...external,carrera_id:eiib.id});
    assert.equal(sameExternal.id,pending.id);
    assert.equal(sameExternal.carrera_id,eiib.id);

    const fixtureName=(await readdir(new URL('../documentos/',import.meta.url))).find(name=>name.endsWith('.docx'));
    const word=await readFile(new URL('../documentos/'+fixtureName,import.meta.url));
    const preview=await check(api.post('/api'+term+'/importaciones/word?carrera_id='+eiib.id)
      .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(word),200);
    const target=preview.unidades.find(u=>u.codigo==='AEI24');
    assert.equal(target.bloques.length,6);
    // Aisla el curso real sin importar las otras clases del documento.
    await db.query(`UPDATE public.horario_importacion AS h
      SET original=jsonb_set(h.original,'{unidades}',(SELECT jsonb_agg(u)
        FROM jsonb_array_elements(h.original->'unidades') u WHERE u->>'clave'=$2))
      WHERE id=$1`,{bind:[preview.id,target.clave]});

    const imported=await post(term+'/importaciones/'+preview.id+'/confirmar',{},200);
    const [matter]=imported.materias;
    assert.equal(matter.origen.codigo,'AEI24');
    assert.equal(String(matter.asignaturas[0].asignatura_id),String(course.id));
    assert.equal(matter.estado,'PENDIENTE');
    const slots=items=>items.map(s=>[s.dia,s.hora_inicio,s.hora_fin,s.aula_referencia,s.grupo_ciclo]);
    const path=term+'/materias-importadas/'+matter.id;
    const candidates=await get(path+'/candidatos');
    assert.ok(candidates.some(c=>c.tipo==='NOMBRADO' && c.id===fixed.persona.id && c.disponible));
    assert.ok(candidates.some(c=>c.tipo==='CONTRATADO' && c.id===contracted.persona.id && c.disponible));
    assert.ok(candidates.some(c=>c.tipo==='EXTERNO' && c.id===pending.id && c.departamento_id===origin.id
      && c.departamento===origin.nombre && c.disponible));
    await put(path+'/docente',{docente_id:fixed.persona.id},422);
    await put(term+'/personal/'+fixed.persona.id,{...profile,jornada:10});
    const overLimit=(await get(path+'/candidatos')).find(c=>c.id===fixed.persona.id);
    assert.equal(overLimit.horas,11);
    assert.equal(overLimit.disponible,false);
    await post(path+'/docente/validar',{docente_id:fixed.persona.id},409);
    await put(term+'/personal/'+fixed.persona.id,profile);
    const choose=async docente_id=>{
      const validation=await post(path+'/docente/validar',{docente_id},200);
      return put(path+'/docente',{docente_id,docente_anterior_id:validation.docente_anterior_id,confirmar:true});
    };
    const assigned=await choose(fixed.persona.id);
    assert.equal(assigned.materias[0].estado,'ASIGNADO');
    assert.equal(assigned.materias[0].grupo_importado_id,matter.grupo_importado_id);
    assert.equal(assigned.sesiones.length,6);
    assert.ok(assigned.sesiones.every(s=>s.docente_id===fixed.persona.id));
    assert.deepEqual(slots(assigned.sesiones),slots(imported.sesiones));
    for (const teacherId of [contracted.persona.id,pending.id]) {
      const updated=await choose(teacherId);
      assert.ok(updated.sesiones.every(slot=>slot.docente_id===teacherId));
      assert.deepEqual(slots(updated.sesiones),slots(imported.sesiones));
    }
    await del(term+'/importaciones/'+preview.id);
  });
  const {removeAcademicPeriod}=await import('./remove-period.js');
  const removedPeriod=await removeAcademicPeriod('2026-II',{execute:true});
  assert.equal(removedPeriod.ejecutado,true);
  const periodsAfter=await db.query('SELECT nombre FROM public.periodo_academico ORDER BY nombre');
  assert.ok(periodsAfter[0].some(period=>period.nombre==='2027-I'));
  assert.ok(!periodsAfter[0].some(period=>period.nombre==='2026-II'));
  const profilesAfter=await db.query(`SELECT count(*)::int total FROM public.docente_periodo
    WHERE docente_id=$1 AND periodo_id=$2`,{bind:[fixed.persona.id,nextPeriod.id]});
  const oldProfilesAfter=await db.query(`SELECT count(*)::int total FROM public.docente_periodo
    WHERE docente_id=$1 AND periodo_id=$2`,{bind:[fixed.persona.id,oldPeriod.id]});
  assert.equal(profilesAfter[0][0].total,1);
  assert.equal(oldProfilesAfter[0][0].total,0);
  assert.equal(removedPeriod.datos_globales_conservados.docentes,4);
  await t.test('autoriza AEI81 y AEI91 por bloque y vuelve a bloquear al revocar',async()=>{
    const term=await post('/periodos',{nombre:'2089-I'});
    const path='/periodos/'+term.id;
    const createTeacher=(nombres)=>post(path+'/personal',{nombres,apellidos:'Prueba',tipo:'NOMBRADO',
      jornada:40,situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
    await createTeacher('Dra. Rosa Luz');
    await createTeacher('Dr. Marco Luis');
    const replacement=await createTeacher('Mg. Elena Sol');
    const readWord=async(kind)=>{
      const zip=await JSZip.loadAsync(await makeWord());
      let xml=await zip.file('word/document.xml').async('string');
      const teacherName=kind==='practice'?'Dra. Rosa Luz Prueba':'Dr. Marco Luis Prueba';
      const teacherLine='</w:t></w:r></w:p><w:p><w:r><w:t>'+teacherName;
      xml=xml.replaceAll('Dr. Fijo Prueba',teacherName).replace('TUTORÍA','');
      if(kind==='practice'){
        xml=xml.replace('TST1 Curso fijo','AEI81 PPP Docente en Primera Infancia')
          .replace('TST2 Curso pendiente','AEI91 Práctica Preprofesional Docente en Segunda Infancia'+teacherLine)
          .replace('TST4 Otro curso pendiente','AEI99 Práctica Preprofesional sin cruce'+teacherLine);
      }else{
        xml=xml.replace('CICLO: I','CICLO: II').replace('TST1 Curso fijo','TSA1 Curso regular')
          .replace('TST2 Curso pendiente','TSA2 Otro curso regular'+teacherLine)
          .replace('TST4 Otro curso pendiente','');
      }
      zip.file('word/document.xml',xml);
      const buffer=await zip.generateAsync({type:'nodebuffer'});
      const preview=await check(api.post('/api'+path+'/importaciones/word?carrera_id='+eiib.id)
        .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        .set('X-Filename',kind+'.docx').send(buffer),200);
      return post(path+'/importaciones/'+preview.id+'/confirmar',{},200);
    };
    const practices=await readWord('practice');
    const regular=await readWord('regular');
    const review=()=>get(path+'/horario-importado/resumen');
    const finalize=(status)=>post(path+'/horario-importado/finalizar',{},status);
    const authorize=(id,autorizado,status=200)=>put(path+'/horario-importado/bloques/'+id+'/cruce-aula',{autorizado},status);
    const session=(data,code)=>data.sesiones.find(slot=>slot.materia_importada_id===
      data.materias.find(matter=>matter.origen.codigo===code).id);
    const initial=await review();
    assert.deepEqual(initial.cruces_aula_practicas.map(block=>block.codigo).sort(),['AEI81','AEI91']);
    for(const block of initial.cruces_aula_practicas){
      assert.equal(block.autorizado,false);
      assert.match(block.cruces.join(' '),/aula TEST-301 el día \d, 07:00–09:00/);
      assert.ok(initial.conflictos.includes(block.cruces[0]));
    }
    assert.ok(practices.materias.every(matter=>matter.estado==='FIJO'));
    await authorize(session(practices,'AEI99').id,true,409);
    await authorize(session(regular,'TSA1').id,true,422);
    await finalize(409);
    const first=session(practices,'AEI81').id;
    const second=session(practices,'AEI91').id;
    const target=regular.materias.find(matter=>matter.origen.codigo==='TSA1');
    const assignment=path+'/materias-importadas/'+target.id+'/docente';
    const context=await get(assignment+'/cruces');
    assert.deepEqual(context.bloqueos,[]);
    assert.equal(context.cruces.length,1);
    assert.match(context.cruces[0].mensaje,/AEI81 y TSA1: cruce de aula TEST-301 el día 1, 07:00–09:00/);
    const payload={docente_id:replacement.persona.id,docente_anterior_id:target.docente_id,confirmar:true};
    await put(assignment,payload,409);
    assert.equal((await get(assignment+'/cruces')).cruces[0].autorizado,false);
    assert.equal((await get(path+'/importaciones/'+regular.id)).materias.find(m=>m.id===target.id).docente_id,target.docente_id);
    const saved=await put(assignment,{...payload,cruces_aula_autorizados:[context.cruces[0].id]});
    assert.equal(saved.materias.find(m=>m.id===target.id).docente_id,replacement.persona.id);
    assert.equal((await get(assignment+'/cruces')).cruces[0].autorizado,true);
    await authorize(second,true);
    await authorize(first,true);
    const allowed=await review();
    assert.equal(allowed.cruces_aula_practicas.filter(block=>block.autorizado).length,2);
    assert.deepEqual(allowed.conflictos,[]);
    await authorize(first,false);
    const revoked=await review();
    assert.equal(revoked.cruces_aula_practicas.find(block=>block.codigo==='AEI81').autorizado,false);
    assert.equal(revoked.cruces_aula_practicas.find(block=>block.codigo==='AEI91').autorizado,true);
    await finalize(409);
    await authorize(first,true);
    const after=await get(path+'/importaciones/'+practices.id);
    assert.deepEqual(after.sesiones,practices.sesiones);
    assert.deepEqual(after.materias,practices.materias);
    await finalize(200);
    await post(path+'/horario-importado/generar-carga',{},200);
  });
  await t.test('EIIB 2026-II: la previsualización y las 173 sesiones conservan todos los intervalos',async()=>{
    const term=await post('/periodos',{nombre:'2090-I'});
    const base='/periodos/'+term.id;
    const dir=new URL('../documentos/',import.meta.url);
    const file=(await readdir(dir)).find(name=>name.startsWith('Horario EIIB 2026-II')&&name.endsWith('.docx'));
    const document=await readFile(new URL(file,dir));
    const parsed=await parseWordSchedule(document);
    const teacherIds=new Map();
    for(const fullName of new Set(parsed.unidades.map(unit=>unit.docente_original).filter(Boolean))){
      const staff=await post(base+'/personal',{nombres:'Docente Word '+(teacherIds.size+1),apellidos:'Prueba',
        tipo:'NOMBRADO',jornada:40,situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
      teacherIds.set(fullName,staff.persona.id);
    }
    const preview=await check(api.post('/api'+base+'/importaciones/word?carrera_id='+eiib.id)
      .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .set('X-Filename','EIIB.docx').send(document),200);
    const url=base+'/importaciones/'+preview.id;
    const resolutions=Object.fromEntries(preview.unidades.filter(u=>u.ciclo==null||u.docente_original)
      .map(u=>[u.clave,{...u.seleccion,ciclo:u.ciclo??u.ciclo_referencia,
        docente_id:teacherIds.get(u.docente_original)??'',docente_confirmado:Boolean(u.docente_original)}]));
    const ready=Object.keys(resolutions).length?await put(url,{resoluciones:resolutions}):preview;
    const confirmed=await post(url+'/confirmar',{},200);
    const tuple=(code,cycle,group,day,start,end,room)=>JSON.stringify([code,Number(cycle),group,day,start,end,room]);
    const expected=ready.unidades.flatMap(u=>u.bloques.map(b=>tuple(u.codigo,u.seleccion.ciclo||u.ciclo,
      u.seleccion.seccion||u.seccion,b.dia,b.inicio,b.fin,b.aula_original)));
    const actual=confirmed.sesiones.map(b=>{
      const m=confirmed.materias.find(m=>m.id===b.materia_importada_id);
      return tuple(m.origen.codigo,m.grupo_ciclo,m.grupo_seccion,b.dia,b.inicio,b.fin,b.aula_referencia||'');
    });
    assert.equal(expected.length,173);
    assert.deepEqual(actual.sort(),expected.sort());
    const triad=confirmed.sesiones.filter(b=>b.dia===3&&b.aula_referencia==='302')
      .map(b=>[confirmed.materias.find(m=>m.id===b.materia_importada_id).origen.codigo,b.inicio,b.fin])
      .filter(([code])=>['AEI67','AEI62','AEI63'].includes(code)).sort((left,right)=>left[1]-right[1]);
    assert.deepEqual(triad,[['AEI67',14,17],['AEI62',17,18],['AEI63',18,20]]);
  });
  await t.test('bloquea una celda sin hora y confirma solo después de resolverla',async()=>{
    const term=await post('/periodos',{nombre:'2091-I'});
    const base='/periodos/'+term.id;
    const zip=await JSZip.loadAsync(await makeWord());
    const xml=await zip.file('word/document.xml').async('string');
    zip.file('word/document.xml',xml.replace('07:00 a 08:00','Hora ilegible'));
    const buffer=await zip.generateAsync({type:'nodebuffer'});
    const preview=await check(api.post('/api'+base+'/importaciones/word?carrera_id='+eiib.id)
      .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .set('X-Filename','duda.docx').send(buffer),200);
    const url=base+'/importaciones/'+preview.id;
    const uncertain=preview.unidades.find(unit=>unit.codigo==='TST2').bloques[0];
    assert.equal(uncertain.dia,2);
    assert.equal(uncertain.inicio,null);
    assert.equal(uncertain.horario_pendiente,true);
    assert.match(uncertain.duda_horario,/intervalo horario inequívoco/);
    await post(url+'/confirmar',{},422);
    await put(base+'/personal/'+fixed.persona.id,{nombres:'Dr. Fijo',apellidos:'Prueba',tipo:'NOMBRADO',
      jornada:40,situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
    const resolutions=Object.fromEntries(preview.unidades.map(u=>[u.clave,{
      ...u.seleccion,bloques:u.bloques.map(b=>({dia:b.dia,inicio:7,fin:9,ambiente_id:null})),
      docente_id:u.docente_original?fixed.persona.id:'',
    }]));
    const ready=await put(url,{resoluciones:resolutions});
    assert.ok(ready.unidades.every(u=>u.bloques.every(b=>!b.horario_pendiente)));
    const confirmed=await post(url+'/confirmar',{},200);
    assert.ok(confirmed.sesiones.every(b=>b.inicio===7&&b.fin===9));
  });
  await t.test('Fusiones: aplica filas documentadas, consolida con confirmación y cuenta la carga una vez',async()=>{
    const term=await post('/periodos',{nombre:'2092-I'});
    const root='/periodos/'+term.id;
    const base=root+'/fusiones';
    const course=(codigo,plan,practica,creditos)=>post('/catalogos/asignaturas/ficha',{
      carrera_id:eiib.id,codigo,plan,nombre:'Curso '+codigo,ciclo:1,teoria:2,practica,laboratorio:0,creditos,periodo_id:term.id,
    });
    const a=await course('AEI42','Plan de prueba 2022',3,4);
    const b=await course('EI501','Plan de prueba 2019',1,2);
    const c=await course('TST21','Plan de prueba 2019',1,3);
    const d=await course('TST22','Plan de prueba 2022',2,2);
    const e=await course('TST23','Plan de prueba 2022',2,4);
    const registry=root+'/combinaciones-permitidas/'+eiib.id;
    const keyPath=key=>registry+'/'+encodeURIComponent(key);
    const select=({id,codigo,nombre})=>({codigo,nombre,asignatura_id:id});
    await post(registry,{cursos:[select(a)]},422);
    await post(registry,{cursos:[select(a),select(a)]},422);
    const pair=await post(registry,{cursos:[select(a),select(b)]});
    await post(registry,{cursos:[select(b),select(a)]},409);
    const custom=await post(registry,{cursos:[select(d),select(c)]});
    await put(keyPath(custom.id),{cursos:[select(b),select(a)]},409);
    const edited=await put(keyPath(custom.id),{cursos:[...custom.cursos,select(e)]});
    assert.equal(edited.id,custom.id);
    assert.equal(edited.clave,'TST21/TST22/TST23');
    const otherSchool=careers.find(item=>item.codigo==='CPG');
    await post('/periodos/'+term.id+'/combinaciones-permitidas/'+otherSchool.id,{cursos:[select(c),select(d)]},422);
    await post('/periodos/'+term.id+'/combinaciones-permitidas/'+otherSchool.id,{cursos:[
      {codigo:c.codigo,nombre:c.nombre},{codigo:'MANUAL0',nombre:'Curso manual'},
    ]},422);
    await put(keyPath(edited.id),{cursos:[{...edited.cursos[0],codigo:'TST24'},...edited.cursos.slice(1)]},422);
    const corrected=await put(keyPath(edited.id),{cursos:[
      {...edited.cursos[0],codigo:'TST24',nombre:'Nombre corregido',asignatura_id:null},...edited.cursos.slice(1),
    ]});
    assert.equal(corrected.id,edited.id);
    assert.equal(corrected.cursos[0].id,edited.cursos[0].id);
    assert.equal(corrected.clave,'TST21/TST23/TST24');
    assert.equal((await get('/catalogos/asignaturas/'+d.id)).codigo,d.codigo);
    const seed=[{id:'f1211c37-6c70-4cc9-8bb8-2190a6ef6371',codigo:'AEI11',nombre:'Cultura de crianza'},{id:'f1211c37-6c70-4cc9-8bb8-2190a6ef6372',codigo:'',nombre:'Fundamentos de la educación',nota:'Verificar'},
      {id:'f1211c37-6c70-4cc9-8bb8-2190a6ef6373',codigo:'',nombre:'Cultura de crianza 2019',nota:'Verificar'}];
    const [[draft]]=await db.query(`INSERT INTO public.periodo_fusion_permitida(periodo_id,escuela,combinacion,cursos)
      VALUES ($1,'EIIB',NULL,$2::jsonb) RETURNING id`,{bind:[term.id,JSON.stringify(seed)]});
    const partial=await put(keyPath(draft.id),{cursos:[seed[0],{...seed[1],codigo:'EI101'},seed[2]]});
    assert.equal(partial.clave,null);
    assert.equal(partial.cursos[1].nota,undefined);
    assert.equal(partial.cursos[2].nota,'Verificar');
    await put(root+'/personal/'+fixed.persona.id,profile);
    const zip=await JSZip.loadAsync(await makeWord());
    const xml=await zip.file('word/document.xml').async('string');
    zip.file('word/document.xml',xml.replace('TST1 Curso fijo','AEI42 Planificación curricular')
      .replace('TST2 Curso pendiente','EI501 Teoría del diseño curricular II')
      .replace('TST4 Otro curso pendiente','AEI11 Cultura de crianza</w:t></w:r></w:p><w:p><w:r><w:t>Dr. Fijo Prueba')
      .replace('TUTORÍA',''));
    const word=await zip.generateAsync({type:'nodebuffer'});
    const preview=await check(api.post('/api'+root+'/importaciones/word?carrera_id='+eiib.id)
      .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .set('X-Filename','fusion.docx').send(word),200);
    const imported=root+'/importaciones/'+preview.id;
    const before=await post(imported+'/confirmar',{},200);
    const courseByCode=code=>before.materias.find(item=>item.asignaturas[0]?.codigo===code);
    const main=courseByCode('AEI42'), side=courseByCode('EI501'), third=courseByCode('AEI11');
    const payload={carrera_id:eiib.id,materia_principal_id:main.id,combinacion:pair.id};
    await post(base,{...payload,combinacion:'AEI42/AEI11'},422);
    const proposed=await post(base,payload,200);
    assert.ok(proposed.confirmacion);
    assert.deepEqual(proposed.consolidar.map(item=>item.id),[side.id]);
    assert.equal((await get(root+'/fusiones-programadas?carrera_id='+eiib.id)).programadas.length,0);
    await post(base,{...payload,confirmacion:proposed.confirmacion});
    await post(base,payload,409);
    await post(base,{...payload,materia_principal_id:third.id,combinacion:draft.id},422);
    const triple=await put(keyPath(draft.id),{cursos:[...partial.cursos.slice(0,2),{...partial.cursos[2],codigo:'EI102'}]});
    assert.equal(triple.id,draft.id);
    assert.equal(triple.clave,'AEI11/EI101/EI102');
    assert.equal((await get(root+'/fusiones-programadas?carrera_id='+eiib.id)).pendientes.length,0);
    await post(base,{...payload,materia_principal_id:third.id,combinacion:triple.id});
    const after=await get(imported);
    assert.deepEqual(after.sesiones.filter(item=>item.materia_importada_id===main.id),
      before.sesiones.filter(item=>item.materia_importada_id===main.id));
    assert.ok(!after.sesiones.some(item=>item.materia_importada_id===side.id));
    assert.equal(after.materias.find(item=>item.id===third.id).fusion_programada.length,3);

    await post(root+'/horario-importado/finalizar',{},200);
    await post(root+'/horario-importado/generar-carga',{},200);
    await post(root+'/horario-importado/generar-carga',{},200);
    const report=await get(root+'/reportes/carga');
    const teacher=report.hojas.flatMap(sheet=>sheet.docentes).find(row=>row.filas.some(item=>item.codigo==='AEI42'));
    assert.equal(teacher.total,4);
    assert.deepEqual(teacher.filas.filter(item=>item.contabiliza).map(item=>[item.codigo,item.horas]).sort(),
      [['AEI11',2],['AEI42',2]]);
    assert.deepEqual(teacher.filas.filter(item=>item.fusion_informativa).map(item=>[item.codigo,item.horas]).sort(),
      [['EI101',null],['EI102',null],['EI501',null]]);

    const assignments=async id=>(await get('/catalogos/asignaturas?activos=1&periodo_id='+id)).items.map(({periodo_id,...course})=>course);
    const profiles=async id=>(await db.query(`SELECT to_jsonb(d)-'id'-'periodo_id' ficha
      FROM public.docente_periodo d WHERE periodo_id=$1 ORDER BY docente_id`,{bind:[id]}))[0];
    const combinations=id=>get('/periodos/'+id+'/fusiones-programadas?carrera_id='+eiib.id);
    const preserved=await get(imported);
    await del(keyPath(pair.id));
    await put(keyPath(triple.id),{cursos:triple.cursos.slice(1)});
    await post(base,payload,422);
    await post(base,{...payload,materia_principal_id:third.id,combinacion:triple.id},422);
    assert.deepEqual((await get(imported)).sesiones,preserved.sesiones);
    assert.deepEqual((await get(imported)).materias.map(row=>row.fusion_programada),
      preserved.materias.map(row=>row.fusion_programada));
    assert.deepEqual(await get(root+'/reportes/carga'),report);
    const sourceCourses=await assignments(term.id);
    const sourceProfiles=await profiles(term.id);
    const sourceCombinations=(await combinations(term.id)).combinaciones;
    assert.equal(sourceCourses.length,5);
    assert.ok(sourceCourses.every(course=>course.laboratorio===0 && course.horas>0));
    assert.equal(sourceProfiles.length,1);
    assert.deepEqual(sourceCombinations.map(row=>row.clave),['EI101/EI102','TST21/TST23/TST24']);
    const values=records=>records.map(({clave,cursos})=>[clave,cursos.map(({id,...course})=>course)]);
    const checks=['copiar_asignaturas','copiar_docentes','copiar_fusiones'];
    for(let mask=0;mask<8;mask++){
      const options=Object.fromEntries(checks.map((key,index)=>[key,Boolean(mask&(1<<index))]));
      const cloned=await post('/periodos',{nombre:(2100+mask)+'-I',copiar_desde:term.id,...options});
      assert.deepEqual(await assignments(cloned.id),options.copiar_asignaturas ? sourceCourses : []);
      assert.deepEqual(await profiles(cloned.id),options.copiar_docentes ? sourceProfiles : []);
      const fusions=await combinations(cloned.id);
      assert.deepEqual(values(fusions.combinaciones),options.copiar_fusiones ? values(sourceCombinations) : []);
      if(mask===7){
        const copied=fusions.combinaciones.find(row=>row.clave===corrected.clave);
        assert.notEqual(copied.id,corrected.id);
        await del('/periodos/'+cloned.id+'/combinaciones-permitidas/'+eiib.id+'/'+copied.id);
        assert.deepEqual((await combinations(term.id)).combinaciones,sourceCombinations);
        const isolated=await put('/catalogos/asignaturas/ficha/'+a.id,{
          periodo_id:cloned.id,carrera_id:eiib.id,plan:'Malla temporal de validación',
          codigo:'TST-SEM-EDIT',nombre:'Ficha aislada de prueba',ciclo:2,creditos:2,teoria:1,practica:2,laboratorio:0,
        });
        assert.equal(isolated.codigo,'TST-SEM-EDIT');
        assert.equal(isolated.ciclo,2);
        assert.equal(Number(isolated.creditos),2);
        assert.equal(isolated.horas,3);
        assert.notEqual(isolated.plan_id,sourceCourses.find(course=>course.id===a.id).plan_id);
        assert.deepEqual(await assignments(term.id),sourceCourses);
      }
      assert.deepEqual(fusions.programadas,[]);
      assert.deepEqual(fusions.historicas,[]);
      const impact=await get('/periodos/'+cloned.id+'/impacto-eliminacion');
      for(const group of ['importaciones','bloques','asignaturas_horario','asignaciones','dirigidos','carga_generada','ofertas','grupos','fusiones']){
        assert.equal(impact.conteos[group],0,group);
      }
      assert.equal(impact.contiene_datos,mask!==0);
    }
  });
  await t.test('EIE02 suma 2 horas antes de finalizar y se exporta como DIRIGIDO una sola vez',async()=>{
    const term=await post('/periodos',{nombre:'2093-I'});
    const root='/periodos/'+term.id;
    const teacherName='Mg. Dirigida Prueba';
    const teacher=await post(root+'/personal',{nombres:'Mg. Dirigida',apellidos:'Prueba',tipo:'CONTRATADO',
      condicion:'C 36 Hrs',jornada:18,situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id});
    const course=await post('/catalogos/asignaturas/ficha',{codigo:'EIE02',nombre:'Dibujo y Pintura',
      periodo_id:term.id,carrera_id:eiib.id,plan:'Prueba de dirigido',ciclo:6,creditos:2,teoria:1,practica:1,laboratorio:0});
    const zip=await JSZip.loadAsync(await makeWord());
    const xml=await zip.file('word/document.xml').async('string');
    zip.file('word/document.xml',xml.replaceAll('Dr. Fijo Prueba',teacherName)
      .replace('TST2 Curso pendiente','TST2 Curso de prueba</w:t></w:r></w:p><w:p><w:r><w:t>'+teacherName)
      .replace('TST4 Otro curso pendiente','').replace('TUTORÍA','')
      .replace('07:00 a 08:00','07:00 a 11:00').replace('08:00 a 09:00','11:00 a 15:00'));
    const word=await zip.generateAsync({type:'nodebuffer'});
    const preview=await check(api.post('/api'+root+'/importaciones/word?carrera_id='+eiib.id)
      .set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .set('X-Filename','dirigido.docx').send(word),200);
    const imported=root+'/importaciones/'+preview.id;
    const confirmed=await post(imported+'/confirmar',{},200);
    const review=()=>get(root+'/horario-importado/resumen');
    const teacherSummary=async()=> (await review()).docentes.find(item=>item.id===teacher.persona.id);
    assert.equal((await teacherSummary()).horas,16);
    assert.match((await review()).conflictos.join(' '),/Faltan 2 h/);
    await post(root+'/horario-importado/finalizar',{},409);
    const path=root+'/cursos-dirigidos/'+eiib.id;
    const payload={asignatura_id:course.id,docente_periodo_id:teacher.ficha.id,horas:99};
    const choices=await get(path);
    assert.equal(choices.editable,true);
    assert.equal(choices.horas,2);
    assert.ok(choices.asignaturas.some(item=>item.id===course.id));
    const created=await post(path,payload);
    assert.equal(created.horas,2);
    assert.equal((await put(path+'/'+created.id,payload)).horas,2);
    assert.equal((await teacherSummary()).horas,18);
    assert.deepEqual((await review()).conflictos,[]);
    await del(path+'/'+created.id);
    assert.equal((await teacherSummary()).horas,16);
    const registered=await post(path,payload);
    assert.deepEqual((await get(imported)).sesiones,confirmed.sesiones);
    await post(root+'/horario-importado/finalizar',{},200);
    await put(path+'/'+registered.id,payload,409);
    const generated=await post(root+'/horario-importado/generar-carga',{},200);
    assert.deepEqual((await post(root+'/horario-importado/generar-carga',{},200)).asignaciones,generated.asignaciones);
    const load=await get(root+'/carga');
    const detail=load.docentes.find(item=>item.docente_id===teacher.persona.id);
    assert.equal(detail.horas_asignadas,18);
    assert.equal(detail.horas_dirigidas,2);
    assert.deepEqual(detail.asignaciones.filter(item=>item.modalidad==='DIRIGIDO')
      .map(item=>[item.ofertas[0].codigo,item.horas]),[['EIE02',2]]);
    const report=await get(root+'/reportes/carga');
    const reported=report.hojas.flatMap(sheet=>sheet.docentes).find(item=>item.id===teacher.ficha.id);
    assert.equal(reported.total,18);
    assert.deepEqual(reported.filas.filter(row=>row.codigo==='EIE02').map(row=>[row.grupo,row.horas,row.contabiliza]),
      [['DIRIGIDO',2,true]]);
    const response=await api.get('/api'+root+'/reportes/carga.xlsx').buffer(true).parse((res,callback)=>{
      const content=[];
      res.on('data',chunk=>content.push(chunk));
      res.on('end',()=>callback(null,Buffer.concat(content)));
    });
    assert.equal(response.status,200);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(response.body);
    const matches=[];
    for(const sheet of book.worksheets)sheet.eachRow(row=>{
      if(row.values.includes('EIE02'))matches.push(row.values);
    });
    assert.equal(matches.length,1);
    assert.ok(matches[0].includes('DIRIGIDO'));
    assert.ok(matches[0].includes('Dibujo y Pintura'));
  });
});
