import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Sequelize } from 'sequelize';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { env } from '../src/config/env.js';
import {makeWord} from '../test/fixtures/word.js';

const name = 'carga_pruebas_' + randomBytes(5).toString('hex');
const configuredDb = { ...env.db };
const connection = new Sequelize(env.db.name,env.db.user,env.db.password,{
  host:env.db.host, port:env.db.port, dialect:'postgres', logging:false,
});
try {
  await connection.query(`CREATE DATABASE "${name}"`);
} finally { await connection.close(); }
env.db.name=name;
const { default:db }=await import('../src/config/db.js');
const { migrate }=await import('./migrate.js');
const { default:app }=await import('../src/app.js');
const { initializeOperator }=await import('../src/services/auth.service.js');
const { summarizeTeacher }=await import('../src/services/load.service.js');
const { exportLoad }=await import('../src/services/reports.service.js');
console.log('Base aislada de pruebas:',name);
const raw=request(app);
const api=request.agent(app);
const secret=randomBytes(18).toString('base64url');
const check=async (pending,status) => {
  const res=await pending;
  assert.equal(res.status,status,JSON.stringify(res.body));
  return res.body;
};
const post=(url,data,status=201) => check(api.post('/api'+url).send(data),status);
const get=(url) => check(api.get('/api'+url),200);
const put=(url,data,status=200) => check(api.put('/api'+url).send(data),status);
const cat=(key,data,status=201) => post('/catalogos/'+key,data,status);
const list=(key) => get('/catalogos/'+key);
const remove=(url,data,status=204) => check(api.delete('/api'+url).send(data),status);
const createPdf=async (title,width) => {
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([width,500]);
  page.drawText(title,{ x:40,y:430,size:20,font:await pdf.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await pdf.save());
};

test('Flujo integrado con PostgreSQL, API y archivos',async (t) => {
  t.after(async () => {
    await db.close();
    const cleanup = new Sequelize(configuredDb.name,configuredDb.user,configuredDb.password,{
      host:configuredDb.host,port:configuredDb.port,dialect:'postgres',logging:false,
    });
    try {
      await cleanup.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()',{bind:[name]});
      await cleanup.query(`DROP DATABASE IF EXISTS "${name}"`);
    } finally { await cleanup.close(); }
  });
  const baseline = await readFile(new URL('../migrations/001_esquema.sql', import.meta.url), 'utf8');
  await db.query(baseline);
  await db.query('INSERT INTO public.departamento_academico(nombre) VALUES($1)', { bind: ['Departamento preexistente'] });
  await migrate(db);
  await migrate(db);
  const [[preserved]] = await db.query('SELECT nombre FROM public.departamento_academico WHERE id=1');
  assert.equal(preserved.nombre,'Departamento preexistente');
  const run=async (title,fn) => {
    let failure;
    await t.test(title,async () => {
      try { await fn(); } catch (error) { failure=error; throw error; }
    });
    if (failure) throw failure;
  };
  await run('acceso, usuario único, credenciales, recuperación y revocación',async () => {
    await check(raw.get('/api/health/db'),200);
    await check(raw.get('/api/periodos'),401);
    await initializeOperator('operador_pruebas',secret,'Operador de pruebas');
    const [[account]] = await db.query('SELECT id,nombre_usuario,nombre_completo,activo FROM public.usuario');
    assert.deepEqual(account,{id:1,nombre_usuario:'operador_pruebas',nombre_completo:'Operador de pruebas',activo:true});
    await assert.rejects(initializeOperator('otro_operador',secret),{code:'OPERATOR_EXISTS'});
    await post('/auth/login',{usuario:'operador_pruebas',password:'incorrecta'},401);
    await db.query('UPDATE public.usuario SET activo=false');
    await post('/auth/login',{usuario:'operador_pruebas',password:secret},401);
    await db.query('UPDATE public.usuario SET activo=true');
    const login=await api.post('/api/auth/login').send({usuario:'operador_pruebas',password:secret});
    assert.equal(login.status,200);
    assert.match(login.headers['set-cookie'][0],/HttpOnly.*SameSite=Strict/);
    const cookie=login.headers['set-cookie'][0].split(';')[0];
    assert.deepEqual(await get('/auth/me'),{usuario:'operador_pruebas',nombre_completo:'Operador de pruebas'});
    await post('/auth/logout',{},204);
    await check(raw.get('/api/auth/me').set('Cookie',cookie),401);
    await post('/auth/login',{usuario:'operador_pruebas',password:secret},200);
  });
  let period, other, base, eiib, cpg, dept, planE, planC, gE, gC, room, alternate, teacher, jp, sab, resolution;
  let fusion, directed, offers=[], schedule, proposal, attachmentA, attachmentB;
  await run('catálogos, períodos, horas generadas y relaciones por plan y ciclo',async () => {
    const firstPeriod=await post('/periodos',{nombre:'2041-0'});
    assert.equal(firstPeriod.semestre,0);
    assert.equal(firstPeriod.inicio,null);
    assert.deepEqual((await get('/periodos/'+firstPeriod.id+'/carga')).ofertas,[]);
    period=await post('/periodos',{ nombre:'2038-I' });
    assert.match((await post('/periodos',{nombre:' 2038-i '},409)).message,/ya existe/);
    other=await post('/periodos',{ anio:2038,semestre:2,inicio:'2038-08-01',fin:'2038-12-31' });
    base='/periodos/'+period.id;
    await post(base+'/activar',{},200);
    [eiib,cpg]=(await list('carreras')).items;
    dept=await cat('departamentos',{nombre:'Humanidades'});
    planE=await cat('planes',{ carrera_id:eiib.id,codigo:'PE-2038',nombre:'Plan EIIB',anio:2038 });
    planC=await cat('planes',{ carrera_id:cpg.id,codigo:'PC-2038',nombre:'Plan CPG',anio:2038 });
    gE=await cat('grupos',{periodo_id:period.id,plan_id:planE.id,ciclo:1,seccion:'A'});
    gC=await cat('grupos',{periodo_id:period.id,plan_id:planC.id,ciclo:1,seccion:'B'});
    assert.equal(gE.turno,'MANANA');
    const groupPM=await cat('grupos',{periodo_id:other.id,plan_id:planC.id,ciclo:2,seccion:'UNICA'});
    assert.equal(groupPM.turno,'TARDE');
    room=await cat('ambientes',{codigo:'CENTRAL-101',nombre:'Aula 101',ubicacion:'Central',tipo:'AULA'});
    alternate=await cat('ambientes',{codigo:'CENTRAL-102',nombre:'Aula 102',ubicacion:'Central',tipo:'AULA'});
    const createOffer=async (code,group,plan,hours) => {
      const subject=await cat('asignaturas',{plan_id:plan.id,departamento_id:dept.id,codigo:code,nombre:'Curso '+code,ciclo:group.ciclo,
        creditos:9,teoria:2,practica:hours-2,laboratorio:0});
      assert.equal(subject.horas,hours);
      await cat('ofertas',{periodo_id:other.id,grupo_id:group.id,asignatura_id:subject.id},422);
      return cat('ofertas',{periodo_id:period.id,grupo_id:group.id,asignatura_id:subject.id});
    };
    offers=await Promise.all([createOffer('E01',gE,planE,4),createOffer('C01',gC,planC,4),createOffer('E02',gE,planE,5),
      createOffer('C02',gC,planC,4),createOffer('E03',gE,planE,4),createOffer('C03',gC,planC,5)]);
    const p1=await cat('docentes',{identificacion:'PRUEBA-1',nombres:'Ana',apellidos:'Ejemplo'});
    const p2=await cat('docentes',{identificacion:'PRUEBA-2',nombres:'Rosa',apellidos:'Práctica'});
    const p3=await cat('docentes',{identificacion:'PRUEBA-3',nombres:'Luis',apellidos:'Sabático'});
    assert.equal((await get('/catalogos/docentes?q=Práctica')).total,1);
    const offered = await get('/catalogos/asignaturas?solo_oferta=1&carrera=EIIB&periodo_id='+period.id);
    assert.equal(offered.total,3);
    assert.ok(offered.items.every((item) => item.plan_id===planE.id));
    assert.equal((await get('/catalogos/asignaturas?solo_oferta=1&periodo_id='+other.id)).total,0);
    resolution=await cat('documentos',{tipo:'RESOLUCION',numero:'R-01'});
    teacher=await cat('docentes-periodo',{periodo_id:period.id,docente_id:p1.id,tipo:'NOMBRADO',jornada:40,situacion:'DOCENCIA'});
    jp=await cat('docentes-periodo',{periodo_id:period.id,docente_id:p2.id,carrera_reporte_id:cpg.id,tipo:'JP',jornada:40,situacion:'DOCENCIA',horas_cumplimiento:40});
    sab=await cat('docentes-periodo',{periodo_id:period.id,docente_id:p3.id,carrera_reporte_id:eiib.id,tipo:'CONTRATADO',jornada:40,situacion:'SABATICO',documento_id:resolution.id});
    await cat('actividades-jp',{docente_periodo_id:jp.id,descripcion:'Sala de estimulación',horas:4});
    const staff = await get('/catalogos/docentes?carrera=CPG&tipo=JP&periodo_id='+period.id);
    assert.deepEqual(staff.items.map((item) => item.id),[p2.id]);
    await cat('docentes-periodo',{periodo_id:period.id,docente_id:p1.id,tipo:'NOMBRADO',jornada:40,situacion:'DOCENCIA'},409);
  });
  await run('borrador, mínimo obligatorio, dirigido, fusión, sabático y JP',async () => {
    for (const [jornada,minimo] of [[40,20],[32,16],[16,8],[33,16.5]]) {
      assert.equal(summarizeTeacher({jornada,tipo:'NOMBRADO',activo:true,situacion:'DOCENCIA'},[],[]).minimo,minimo);
    }
    for (const [hours,missing] of [[17,0],[15,1]]) {
      assert.equal(summarizeTeacher({jornada:32,tipo:'NOMBRADO',activo:true,situacion:'DOCENCIA'},[{horas:hours}],[]).faltantes,missing);
    }
    const assign=(ids,modalidad,extras={},status=201) => post(base+'/carga',{docente_periodo_id:teacher.id,oferta_ids:ids,modalidad,...extras},status);
    await assign([offers[0].id],'REGULAR');
    await post(base+'/carga-completa',{},409);
    await assign([offers[1].id],'REGULAR');
    directed=await assign([offers[5].id],'DIRIGIDO');
    await assign([offers[4].id],'REGULAR');
    const fusionBody={asignatura_ids:offers.slice(2,4).map((o) => o.asignatura_id),resolucion_id:resolution.id,horas_compartidas:5};
    await post(base+'/fusiones',fusionBody,422);
    await check(api.put('/api/documentos/'+resolution.id+'/pdf').set('Content-Type','application/pdf').set('X-Filename','resolucion.pdf')
      .send(await createPdf(resolution.numero,420)),200);
    const authorization=await post(base+'/fusiones',fusionBody);
    await post(base+'/fusiones',fusionBody,409);
    fusion=await assign([offers[2].id,offers[3].id],'FUSION',{fusion_id:authorization.id,jp_ids:[jp.id]});
    await assign([offers[0].id],'REGULAR',{},409);
    const load=await get(base+'/carga');
    const summary=load.docentes.find((d) => d.id===teacher.id);
    assert.deepEqual([summary.horas_regulares,summary.horas_dirigidas,summary.horas_asignadas],[17,5,22]);
    assert.equal(load.docentes.find((d) => d.id===sab.id).minimo,null);
    assert.equal(load.docentes.find((d) => d.id===jp.id).horas_cumplimiento,'40.00');
    assert.equal(load.docentes.find((d) => d.id===jp.id).minimo,null);
    assert.equal(load.asignaciones.find((a) => a.id===fusion.id).horas,5);
    await post(base+'/carga-completa',{},200);
  });
  await run('franjas, cruces, intervalos adyacentes, tutorías y dependencias',async () => {
    const draft={tipo:'CLASE',asignacion_id:fusion.id,ambiente_id:room.id,dia:1,inicio:7,fin:9};
    const add=(data,status=201) => post(base+'/horario',{...draft,...data},status);
    const first=await add({});
    await add({asignacion_id:directed.id,ambiente_id:alternate.id},409);
    await add({asignacion_id:directed.id,inicio:9,fin:11});
    await add({inicio:8,fin:10},409);
    await add({inicio:9,fin:10,asignacion_id:fusion.id},409);
    await add({dia:6},422);
    await add({inicio:12,fin:14},422);
    await add({inicio:15,fin:17},422);
    await add({dia:2,inicio:7,fin:9});
    await add({dia:3,inicio:7,fin:8},409);
    const tutor=await post(base+'/horario',{tipo:'TUTORIA',grupo_id:gE.id,dia:4,inicio:14,fin:18});
    assert.equal(tutor.ambiente_id,null);
    assert.equal(tutor.docente_id,null);
    await post(base+'/horario',{tipo:'TUTORIA',grupo_id:gC.id,dia:1,inicio:8,fin:9},409);
    await post(base+'/horario',{tipo:'TUTORIA',grupo_id:gE.id,dia:3,inicio:14,fin:18},422);
    await remove(base+'/carga/'+fusion.id,{},409);
    await put(base+'/horario/'+first.id,{...draft,dia:5});
    schedule=await get(base+'/horario');
    assert.equal(schedule.sesiones.find((s) => s.id===first.id).grupos.length,2);
    assert.equal(schedule.sesiones.find((s) => s.id===first.id).docentes.length,2);
  });
  await run('generación conjunta, propuestas parciales y aplicación atómica',async () => {
    const partial=await post(base+'/propuesta',{alcance:'EIIB'},200);
    assert.equal(partial.estado,'PARCIAL');
    assert.ok(partial.causas.some((c) => c.id===fusion.id));
    proposal=await post(base+'/propuesta',{alcance:'TODAS'},200);
    assert.equal(proposal.estado,'COMPLETA',JSON.stringify(proposal.pendientes));
    assert.deepEqual((await get(base+'/horario')).sesiones,schedule.sesiones);
    const duplicated={...proposal,sesiones:[...proposal.sesiones,proposal.sesiones[0]]};
    await post(base+'/aplicar-propuesta',duplicated,409);
    assert.deepEqual((await get(base+'/horario')).sesiones,schedule.sesiones);
    const changed = proposal.sesiones.find((s) => s.tipo==='CLASE' && s.ambiente_id===room.id);
    assert.ok(changed);
    changed.ambiente_id=alternate.id;
    await post(base+'/aplicar-propuesta',proposal,200);
    await post(base+'/aplicar-propuesta',proposal,409);
    schedule=await get(base+'/horario');
    assert.ok(schedule.avance.cursos.every((c) => c.pendientes===0));
    assert.equal(schedule.avance.tutorias.length,0);
    assert.ok(schedule.sesiones.some((s) => s.asignacion_id===changed.asignacion_id && s.ambiente_id===alternate.id && s.dia===changed.dia && s.inicio===changed.inicio));
    const fusionDays=schedule.sesiones.filter((s) => s.asignacion_id===fusion.id).map((s) => s.dia);
    assert.deepEqual(fusionDays,[1,3,5]);
  });
  await run('previsualización, Excel de tres hojas, PDF y orden de anexos',async () => {
    attachmentA=await cat('documentos',{tipo:'CARTA',numero:'A-02'});
    attachmentB=await cat('documentos',{tipo:'RESOLUCION',numero:'R-02'});
    for (const [doc,width] of [[attachmentA,400],[attachmentB,450]]) {
      await check(api.put('/api/documentos/'+doc.id+'/pdf').set('Content-Type','application/pdf').set('X-Filename','anexo.pdf')
        .send(await createPdf(doc.numero,width)),200);
      await cat('documentos-horario',{periodo_id:period.id,carrera_id:eiib.id,documento_id:doc.id,orden:width===400 ? 1 : 2});
    }
    const preview=await get(base+'/reportes/carga');
    assert.equal(preview.hojas.length,3);
    const excel=await api.get('/api'+base+'/reportes/carga.xlsx').buffer(true).parse((res,callback) => {
      const data=[]; res.on('data',(part) => data.push(part)); res.on('end',() => callback(null,Buffer.concat(data)));
    });
    assert.equal(excel.status,200);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(excel.body);
    assert.deepEqual(book.worksheets.map((s) => s.name),['Docentes ordinarios','Educación Inicial','Ciencia Política']);
    assert.equal(book.worksheets[0].getCell('M6').result,22);
    assert.equal(book.worksheets[1].getCell('G6').value,'AÑO SABÁTICO');
    assert.equal(book.worksheets[2].getCell('N6').value,40);
    const report=await get(base+'/reportes/horario/EIIB');
    assert.ok(report.grupos[0].sesiones.some((s) => s.tipo==='TUTORIA' && !s.participantes.length && !s.ambiente_codigo));
    const pdf=await api.post('/api'+base+'/reportes/horario/EIIB/pdf').send({documentos:[attachmentB.id,attachmentA.id]});
    assert.equal(pdf.status,200);
    const combined=await PDFDocument.load(pdf.body);
    assert.deepEqual(combined.getPages().slice(0,3).map((p) => p.getWidth()),[450,400,842]);
    const only=await api.post('/api'+base+'/reportes/horario/EIIB/pdf').send({});
    assert.equal(only.status,200);
    assert.equal((await PDFDocument.load(only.body)).getPageCount(),combined.getPageCount()-2);
    const politics=await api.post('/api'+base+'/reportes/horario/CPG/pdf').send({});
    assert.equal(politics.status,200);
    assert.equal((await PDFDocument.load(politics.body)).getPage(0).getWidth(),842);
    const dir=await mkdtemp(join(tmpdir(),'carga-reportes-'));
    await Promise.all([writeFile(join(dir,'carga.xlsx'),excel.body),writeFile(join(dir,'horario.pdf'),only.body),writeFile(join(dir,'horario-cpg.pdf'),politics.body)]);
    console.log('Reportes de verificación:',dir);
  });
  await run('ficha por semestre y oferta copiada',async () => {
    const staff={nombre_completo:'Persona de prueba',activo:true,tipo:'CONTRATADO',jornada:32,categoria:'DC-B1',condicion:'Dedicación parcial',
      situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id,cargo:'Coordinación',
      referencia_sustento:'Acta de prueba',regla_minimo_pendiente:true,observaciones:'Ficha del primero',horas_referencia:17};
    const staffPeriod='/periodos/'+other.id;
    const next=await post('/periodos',{anio:2040,semestre:1,inicio:'2040-03-01',fin:'2040-07-31'});
    const nextPeriod='/periodos/'+next.id;
    const saved=await post(staffPeriod+'/personal',staff);
    await put(nextPeriod+'/personal/'+saved.persona.id,{...staff,jornada:16,categoria:'DC-B2',observaciones:'Ficha del segundo'});
    await put(staffPeriod+'/personal/'+saved.persona.id,{nombre_completo:staff.nombre_completo,tipo:staff.tipo,jornada:staff.jornada,
      categoria:staff.categoria,condicion:staff.condicion,situacion:staff.situacion,carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id,
      regla_minimo_pendiente:true,observaciones:staff.observaciones});
    const first=(await get(staffPeriod+'/carga')).docentes.find((d) => d.docente_id===saved.persona.id);
    const second=(await get(nextPeriod+'/carga')).docentes.find((d) => d.docente_id===saved.persona.id);
    assert.deepEqual([first.jornada,first.categoria,first.observaciones,first.minimo,first.referencia_sustento,first.horas_referencia],
      [32,'DC-B1','Ficha del primero',16,'Acta de prueba','17.00']);
    assert.deepEqual([second.jornada,second.categoria,second.minimo],[16,'DC-B2',8]);
    const groupIX=await cat('grupos',{periodo_id:next.id,plan_id:planE.id,ciclo:9,seccion:'A'});
    const proposalIX=await post(nextPeriod+'/propuesta',{alcance:'EIIB'},200);
    const tutorIX=proposalIX.sesiones.find((s) => s.tipo==='TUTORIA' && s.grupo_id===groupIX.id);
    assert.deepEqual([tutorIX.dia,tutorIX.inicio,tutorIX.fin,tutorIX.ambiente_id,tutorIX.docente_id],[4,9,13,null,null]);
    await check(api.get('/api'+base+'/revision'),404);
    const withoutCopy=await post('/periodos',{nombre:'2039-II'});
    const termCourses=async (id) => (await get('/catalogos/asignaturas?solo_oferta=1&activos=1&periodo_id='+id)).items;
    assert.deepEqual(await termCourses(withoutCopy.id),[]);
    assert.deepEqual((await get('/periodos/'+withoutCopy.id+'/carga')).ofertas,[]);
    const clone=await post('/periodos',{nombre:'2039-I',copiar_desde:period.id});
    const cloned=await get('/periodos/'+clone.id+'/carga');
    const sourceCourses=await termCourses(period.id);
    assert.deepEqual(await termCourses(clone.id),sourceCourses);
    assert.deepEqual(cloned.ofertas.map((o) => o.asignatura_id).sort(),offers.map((o) => o.asignatura_id).sort());
    assert.ok(cloned.ofertas.every((o) => !offers.some((source) => source.id===o.id || source.grupo_id===o.grupo_id)));
    const removedCourse=cloned.ofertas.find((o) => o.codigo==='C03');
    await put('/periodos/'+clone.id+'/oferta-asignaturas',{asignatura_ids:[removedCourse.asignatura_id],ofertada:false});
    assert.deepEqual(await termCourses(clone.id),sourceCourses.filter((a) => a.id!==removedCourse.asignatura_id));
    assert.deepEqual(await termCourses(period.id),sourceCourses);
    assert.ok((await get(base+'/carga')).ofertas.some((o) => o.asignatura_id===removedCourse.asignatura_id));
    const subject=await cat('asignaturas',{plan_id:planE.id,codigo:'E-NUEVO',nombre:'Materia verificable',ciclo:1,creditos:3,teoria:2,practica:1,laboratorio:0,horas:20});
    const group=cloned.grupos.find((g) => g.carrera==='EIIB');
    const cloneBase='/periodos/'+clone.id;
    assert.equal((await post(cloneBase+'/ofertar',{grupo_id:group.id,asignatura_ids:[subject.id]},200)).agregadas,1);
    assert.equal((await post(cloneBase+'/ofertar',{grupo_id:group.id,filtradas:true,q:'E-NUEVO',carrera:'EIIB'},200)).existentes,1);
    const member=await put(cloneBase+'/personal/'+saved.persona.id,{...staff,regla_minimo_pendiente:false});
    const offer=(await get(cloneBase+'/carga')).ofertas.find((o) => o.asignatura_id===subject.id);
    const assignment={docente_periodo_id:member.ficha.id,oferta_ids:[offer.id],modalidad:'REGULAR'};
    const added=await post(cloneBase+'/carga',assignment);
    assert.equal((await get(cloneBase+'/carga')).docentes[0].horas_asignadas,3);
    await put(cloneBase+'/carga/'+added.id,{...assignment,modalidad:'DIRIGIDO',observaciones:'Editada'});
    assert.equal((await get(cloneBase+'/carga')).docentes[0].horas_dirigidas,3);
    await remove(cloneBase+'/carga/'+added.id,{});
    const refreshed=await get(cloneBase+'/carga');
    assert.equal(refreshed.docentes[0].horas_asignadas,0);
    assert.ok(refreshed.pendientes.some((issue) => issue.tipo==='OFERTA' && issue.id===offer.id));
    assert.equal(cloned.grupos.length,2);
    assert.deepEqual(cloned.asignaciones,[]);
    assert.deepEqual(cloned.docentes,[]);
    assert.deepEqual((await get('/periodos/'+clone.id+'/horario')).sesiones,[]);
    const secondMember=await post(cloneBase+'/personal',{...staff,nombre_completo:'Segunda persona de prueba'});
    const rooms=(await list('ambientes')).items;
    const exclusive=await cat('ambientes',{codigo:'E-EXCLUSIVA',nombre:'Aula de Inicial',ubicacion:'Central',tipo:'AULA',carrera_id:eiib.id});
    const assignOffer=(code,person) => post(cloneBase+'/carga',{docente_periodo_id:person.ficha.id,
      oferta_ids:[cloned.ofertas.find((o) => o.codigo===code).id],modalidad:'REGULAR'});
    const firstCourse=await assignOffer('E01',member);
    const sameTeacher=await assignOffer('C01',member);
    const otherGroup=await assignOffer('C02',secondMember);
    const sameGroup=await assignOffer('E03',secondMember);
    const block={tipo:'CLASE',asignacion_id:firstCourse.id,ambiente_id:rooms[0].id,dia:1,inicio:7,fin:9};
    await post(cloneBase+'/horario',block);
    const clash=(a,r) => post(cloneBase+'/horario',{...block,asignacion_id:a.id,ambiente_id:r.id},409);
    assert.match((await clash(sameTeacher,rooms[1])).message,/docente o JP/);
    assert.match((await clash(otherGroup,rooms[0])).message,/ambiente/);
    assert.match((await clash(sameGroup,rooms[1])).message,/grupo/);
    assert.match((await post(cloneBase+'/horario',{...block,asignacion_id:otherGroup.id,ambiente_id:exclusive.id},422)).message,/ambiente activo compatible/);
  });
  await run('malla pendiente, carga regular y aviso por exceso de horario',async () => {
    const p=await post('/periodos',{nombre:'2042-II'});
    const prefix='/periodos/'+p.id;
    const fields={periodo_id:p.id,carrera_id:eiib.id,plan:'Nueva 2042',codigo:'test-malla',nombre:'Prueba de malla',
      ciclo:3,creditos:3,teoria:3,practica:1,ofertada:true};
    const subject=await post('/catalogos/asignaturas/ficha',fields);
    assert.equal(subject.horas,null);
    await post('/catalogos/asignaturas/ficha',fields,409);
    const load=await get(prefix+'/carga');
    assert.equal(load.grupos[0].seccion,'UNICO');
    const offer=load.ofertas.find((o) => o.asignatura_id===subject.id);
    const teacher=await post(prefix+'/personal',{nombre_completo:'Docente malla',tipo:'NOMBRADO',jornada:32,
      carrera_referencia_id:eiib.id,situacion:'DOCENCIA',regla_minimo_pendiente:false});
    const assignment={docente_periodo_id:teacher.ficha.id,oferta_ids:[offer.id],modalidad:'REGULAR',horas_asignadas:20};
    await post(prefix+'/carga',assignment,422);
    const completed=await put('/catalogos/asignaturas/ficha/'+subject.id,{...fields,practica:2,laboratorio:0,horas:20});
    assert.equal(completed.horas,5);
    const assigned=await post(prefix+'/carga',assignment);
    assert.equal(assigned.horas_semanales,5);
    assert.equal((await put(prefix+'/carga/'+assigned.id,assignment)).horas_semanales,5);
    const slot={tipo:'CLASE',asignacion_id:assigned.id,ambiente_id:room.id,inicio:7};
    await post(prefix+'/horario',{...slot,dia:1,fin:9});
    await post(prefix+'/horario',{...slot,dia:3,fin:9});
    await post(prefix+'/horario',{...slot,dia:5,fin:8});
    const previous=(await get(prefix+'/horario')).sesiones;
    const [group]=load.grupos;
    const updatedGroup=await put('/catalogos/grupos/'+group.id,{periodo_id:p.id,plan_id:group.plan_id,ciclo:String(group.ciclo),seccion:''});
    assert.deepEqual([updatedGroup.id,updatedGroup.ciclo,updatedGroup.seccion],[group.id,3,'UNICA']);
    assert.equal((await get(prefix+'/carga')).asignaciones[0].id,assigned.id);
    assert.deepEqual((await get(prefix+'/horario')).sesiones,previous);
    await put('/catalogos/asignaturas/ficha/'+subject.id,{...fields,laboratorio:0});
    const corrected=await get(prefix+'/carga');
    assert.equal(corrected.asignaciones[0].horas,4);
    assert.equal(corrected.asignaciones[0].horas_semanales,4);
    assert.ok(corrected.avisos.some((a) => a.tipo==='HORARIO_EXCESO'));
    const schedule=await get(prefix+'/horario');
    assert.deepEqual(schedule.sesiones,previous);
    assert.deepEqual(schedule.avance.cursos[0],{id:assigned.id,requeridas:4,programadas:5,pendientes:0,exceso:1});
    const toggle={asignatura_ids:[subject.id],ofertada:false};
    await put(prefix+'/oferta-asignaturas',toggle,409);
    await remove(prefix+'/carga/'+assigned.id,{retirar_sesiones:true});
    await put(prefix+'/oferta-asignaturas',toggle);
    assert.deepEqual((await get(prefix+'/carga')).ofertas,[]);
    const draft=await post('/catalogos/asignaturas/ficha',{...fields,codigo:'ciclo-pendiente',ciclo:null,laboratorio:0,ofertada:false});
    assert.equal(draft.ciclo,null);
    await put(prefix+'/oferta-asignaturas',{asignatura_ids:[subject.id,draft.id],ofertada:true});
    assert.equal((await get(prefix+'/carga')).ofertas.length,1);
  });
  await run('cuadro compartido, créditos numéricos y total de una fusión',async () => {
    const term=await post('/periodos',{nombre:'2043-I'});
    const reportBase='/periodos/'+term.id;
    const ordinario={nombres:'Mg. Luis',apellidos:'Pérez',identificacion:'00000001',tipo:'NOMBRADO',jornada:40,
      categoria:'Principal',codigo_personal:'N-1',carrera_referencia_id:eiib.id,situacion:'DOCENCIA',observaciones:'Cargo y Resolución de prueba'};
    const teacher=await post(reportBase+'/personal',ordinario);
    await put(reportBase+'/personal/'+teacher.persona.id,{...ordinario,apellidos:'Pérez Quispe',identificacion:'00000002',
      categoria:'PrincTC40 Hrs',codigo_personal:'N'});
    const saved=await get('/catalogos/docentes/'+teacher.persona.id);
    assert.deepEqual([saved.nombres,saved.apellidos,saved.identificacion,saved.nombre_completo],
      ['Mg. Luis','Pérez Quispe','00000002','Mg. Luis Pérez Quispe']);
    const [ficha]= (await get(reportBase+'/carga')).docentes;
    assert.deepEqual([ficha.categoria,ficha.codigo_personal,ficha.condicion],['PrincTC40 Hrs','N',null]);
    const create=async (code,name,credits,cycle) => {
      const subject=await post('/catalogos/asignaturas/ficha',{periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo, codigo:code,
        nombre:name,ciclo:cycle,creditos:credits,teoria:3,practica:2,laboratorio:0,ofertada:true});
      return (await get(reportBase+'/carga')).ofertas.find((o) => o.asignatura_id===subject.id);
    };
    const first=await create('EI703','Matemática andina',4,3);
    const second=await create('AEI22','Matemática creativa lúdica pedagógica',4,2);
    const third=await create('AEI82','Didáctica en ciencia y tecnología',4,8);
    const assign=(offers,extra={}) => ({docente_periodo_id:teacher.ficha.id,modalidad:'REGULAR',oferta_ids:offers.map((o) => o.id),...extra});
    const firstAssignment=await post(reportBase+'/carga',assign([first],{horas_asignadas:20}));
    assert.equal(firstAssignment.horas_semanales,5);
    const secondAssignment=await post(reportBase+'/carga',assign([second]));
    const thirdAssignment=await post(reportBase+'/carga',assign([third]));
    const checkReport=async (hours,total) => {
      const preview=await get(reportBase+'/reportes/carga');
      const person=preview.hojas[0].docentes[0];
      assert.deepEqual([person.nombre_completo,person.categoria,person.codigo_personal],['Mg. Luis Pérez Quispe','PrincTC40 Hrs','N']);
      assert.deepEqual(person.filas.map((r) => r.horas),hours);
      assert.equal(person.total,total);
      const excel=await api.get('/api'+reportBase+'/reportes/carga.xlsx').buffer(true).parse((res,done) => {
        const parts=[]; res.on('data',(data) => parts.push(data)); res.on('end',() => done(null,Buffer.concat(parts)));
      });
      assert.equal(excel.status,200);
      const book=new ExcelJS.Workbook();
      await book.xlsx.load(excel.body);
      const sheet=book.worksheets[0];
      assert.deepEqual(sheet.getRow(5).values.slice(1),preview.encabezados);
      assert.deepEqual(['B5','C5','B6','C6','D6'].map((c) => sheet.getCell(c).value),
        ['Cat.','COD.','PrincTC40 Hrs','N','Mg. Luis Pérez Quispe']);
      assert.equal(sheet.getCell('M6').result,total);
      assert.deepEqual(hours.map((_,i) => sheet.getCell('L'+(i+6)).value),hours);
      assert.equal(sheet.getCell('M'+(5+hours.length)).master.address,'M6');
      return { person,sheet,bytes:excel.body };
    };
    const original=await checkReport([5,5,5],15);
    assert.equal(original.sheet.getCell('H6').value,4);
    assert.equal(original.sheet.getCell('H7').value,4);
    assert.equal(original.sheet.getCell('F6').value,'III');
    assert.equal(original.sheet.getCell('F8').value,'VIII');
    assert.match(original.sheet.getCell('O6').value,/Resolución/);
    const regular=await put(reportBase+'/carga/'+thirdAssignment.id,assign([third],{horas_asignadas:20}));
    assert.equal(regular.horas_semanales,5);
    await checkReport([5,5,5],15);
    await put(reportBase+'/carga/'+thirdAssignment.id,assign([third],{modalidad:'DIRIGIDO',horas_asignadas:6}));
    const directedReport=await checkReport([5,5,6],16);
    assert.equal(directedReport.sheet.getCell('F8').value,'DIRIGIDO');
    await remove(reportBase+'/carga/'+secondAssignment.id,{});
    await checkReport([5,6],11);
    await remove(reportBase+'/carga/'+firstAssignment.id,{});
    const authorized=await post(reportBase+'/fusiones',{asignatura_ids:[first.asignatura_id,second.asignatura_id],
      resolucion_id:resolution.id,horas_compartidas:5});
    await db.query("UPDATE public.fusion SET nombre='FUSIÓN EI703' WHERE id=$1",{ bind:[authorized.id] });
    await post(reportBase+'/carga',assign([first,second],{modalidad:'FUSION',fusion_id:authorized.id}));
    const fused=await checkReport([6,5],11);
    assert.deepEqual(fused.person.filas.map((r) => r.grupo),['DIRIGIDO','III\nFUSION\nEI703']);
    assert.equal(fused.sheet.getCell('M6').formula,'SUM(L6,L7)');
    const dir=await mkdtemp(join(tmpdir(),'carga-cuadro-'));
    await Promise.all([writeFile(join(dir,'tres-asignaciones.xlsx'),original.bytes),writeFile(join(dir,'fusion.xlsx'),fused.bytes)]);
    console.log('Cuadros de verificación:',dir);
  });
  await run('cambiar nombramiento conserva la ficha, la carga y el horario',async () => {
    const term=await post('/periodos',{nombre:'2044-I'});
    const url='/periodos/'+term.id;
    const profile={nombres:'Mg. Rosa',apellidos:'Vega Soto',identificacion:'00000004',tipo:'CONTRATADO',jornada:32,categoria:'DCB1',
      codigo_personal:'C 32 Hrs',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id,
      situacion:'DOCENCIA',observaciones:'Resolución de prueba'};
    const teacher=await post(url+'/personal',{...profile,nombres:'Rosa',apellidos:'Vega',identificacion:'00000003',categoria:'DCB2',codigo_personal:'C',jornada:24});
    assert.deepEqual([teacher.ficha.condicion,teacher.ficha.jornada],[null,24]);
    await db.query('UPDATE public.docente_periodo SET condicion=$1 WHERE id=$2',{bind:['Tiempo parcial',teacher.ficha.id]});
    const path=url+'/personal/'+teacher.persona.id;
    await put(path,profile);
    const saved=await get('/catalogos/docentes/'+teacher.persona.id);
    assert.deepEqual([saved.nombres,saved.apellidos,saved.identificacion,saved.nombre_completo],
      ['Mg. Rosa','Vega Soto','00000004','Mg. Rosa Vega Soto']);
    const [contract]= (await get(url+'/carga')).docentes;
    assert.deepEqual([contract.categoria,contract.codigo_personal,contract.condicion],['DCB1','C 32 Hrs','Tiempo parcial']);
    assert.deepEqual([contract.jornada,contract.minimo],[32,16]);
    const course=await post('/catalogos/asignaturas/ficha',{periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo,codigo:'NOM2044',
      nombre:'Curso de prueba de nombramiento',ciclo:3,creditos:4,teoria:3,practica:2,laboratorio:0,ofertada:true});
    const offer=(await get(url+'/carga')).ofertas.find((o) => o.asignatura_id===course.id);
    const assignment=await post(url+'/carga',{docente_periodo_id:teacher.ficha.id,oferta_ids:[offer.id],modalidad:'REGULAR'});
    await post(url+'/horario',{tipo:'CLASE',asignacion_id:assignment.id,ambiente_id:room.id,dia:1,inicio:7,fin:9});
    const original=await get(url+'/horario');
    const contractBook=new ExcelJS.Workbook();
    await contractBook.xlsx.load(await exportLoad(term.id));
    const contractSheet=contractBook.getWorksheet('Educación Inicial');
    assert.deepEqual(['D5','E5','D6','E6','F6'].map((c) => contractSheet.getCell(c).value),
      ['Cat.','COD.','DCB1','C 32 Hrs','Mg. Rosa Vega Soto']);
    const named=await put(path,{...profile,tipo:'NOMBRADO'});
    assert.equal(named.ficha.id,teacher.ficha.id);
    assert.equal(named.ficha.tipo,'NOMBRADO');
    assert.equal(named.ficha.carrera_reporte_id,null);
    const preserved=await get(url+'/horario');
    assert.deepEqual(preserved.asignaciones,original.asignaciones);
    assert.deepEqual(preserved.sesiones,original.sesiones);
    assert.equal(preserved.docentes.find((d) => d.id===teacher.ficha.id).horas_asignadas,5);
    const book=new ExcelJS.Workbook();
    const excel=await api.get('/api'+url+'/reportes/carga.xlsx').buffer(true).parse((res,done) => {
      const chunks=[]; res.on('data',(chunk) => chunks.push(chunk)); res.on('end',() => done(null,Buffer.concat(chunks)));
    });
    assert.equal(excel.status,200);
    await book.xlsx.load(excel.body);
    assert.equal(book.getWorksheet('Docentes ordinarios').getCell('D6').value,'Mg. Rosa Vega Soto');
    for (const data of [{tipo:'JP'},{situacion:'SABATICO'},{situacion:'SIN_DOCENCIA'}]) {
      const rejected=await put(path,{...profile,tipo:'NOMBRADO',...data},409);
      assert.match(rejected.message,/asignaciones o actividades vinculadas/);
    }
    const contracted=await put(path,profile);
    assert.equal(contracted.ficha.id,teacher.ficha.id);
    assert.equal(contracted.ficha.tipo,'CONTRATADO');
    assert.deepEqual((await get(url+'/horario')).sesiones,original.sesiones);
  });
  await run('docencia externa por semestre se programa fuera de la carga local',async () => {
    const departments=(await get('/catalogos/departamentos?ambito=externo')).items;
    const basic=departments.find((d) => d.nombre==='Ciencias Básicas');
    assert.ok(basic?.activo);
    assert.ok(!departments.some((d) => d.nombre==='Educación y Ciencia Política'));
    const url='/catalogos/docentes-externos';
    const externalPeriod=await post('/periodos',{nombre:'2026-II'});
    const nextPeriod=await post('/periodos',{nombre:'2027-I'});
    const term='/periodos/'+externalPeriod.id;
    const initial={nombres:'Mg. Luis',apellidos:'Prueba Externa',identificacion:'00000871',departamento_id:basic.id,
      periodo_id:externalPeriod.id,carrera_id:cpg.id};
    const saved=await post(url,initial);
    assert.equal((await post(url,{...initial,identificacion:' 00000871 '},409)).message,'El docente ya existe');
    const edited=await put(url+'/'+saved.id,{...initial,apellidos:'Prueba Externa Editada'});
    assert.deepEqual([edited.id,edited.nombre_completo,edited.departamento_id],[saved.id,'Mg. Luis Prueba Externa Editada',basic.id]);
    const filtered=async (id) => (await get(url+'?q=Prueba%20Externa&departamento_id='+basic.id+'&periodo_id='+id)).items;
    assert.deepEqual((await filtered(externalPeriod.id)).map((d) => [d.id,d.carrera_id]),[[saved.id,cpg.id]]);
    assert.deepEqual((await filtered(nextPeriod.id)).map((d) => [d.id,d.carrera_id]),[[saved.id,null]]);
    await put(url+'/'+saved.id,{...initial,apellidos:edited.apellidos,periodo_id:nextPeriod.id,carrera_id:eiib.id});
    assert.deepEqual((await filtered(nextPeriod.id)).map((d) => [d.id,d.carrera_id]),[[saved.id,eiib.id]]);
    assert.deepEqual((await filtered(externalPeriod.id)).map((d) => [d.id,d.carrera_id]),[[saved.id,cpg.id]]);
    const withoutDni=await post(url,{...initial,nombres:'Ana',apellidos:'Sin Documento',identificacion:''});
    assert.equal(withoutDni.identificacion,null);
    const [profiles]=await db.query('SELECT id,periodo_id,tipo,jornada_semanal FROM public.docente_periodo WHERE docente_id=$1 ORDER BY periodo_id',{bind:[saved.id]});
    assert.deepEqual(profiles.map((p) => [p.tipo,p.jornada_semanal]),[['EXTERNO',null],['EXTERNO',null]]);
    assert.ok(!(await list('docentes')).items.some((d) => d.id===saved.id));
    await put(term+'/personal/'+saved.id,{...initial,tipo:'NOMBRADO',jornada:32,situacion:'DOCENCIA',carrera_referencia_id:eiib.id},404);
    for (const seccion of ['A','B']) await cat('grupos',{periodo_id:externalPeriod.id,plan_id:planC.id,ciclo:3,seccion});
    for (const [career,plan,code] of [[cpg,planC,'CPG-EXT'],[eiib,planE,'EIIB-EXT']]) {
      await post('/catalogos/asignaturas/ficha',{periodo_id:externalPeriod.id,carrera_id:career.id,plan:plan.codigo,codigo:code,
        nombre:'Curso para vincular '+code,ciclo:3,teoria:1,practica:1,laboratorio:0,ofertada:true});
    }
    const before=await get(term+'/carga');
    const valid=before.ofertas.find((o) => o.codigo==='CPG-EXT' && o.seccion==='B');
    const otherGroup=before.ofertas.find((o) => o.codigo==='CPG-EXT' && o.seccion==='A');
    const invalid=before.ofertas.find((o) => o.codigo==='EIIB-EXT');
    const choice={docente_periodo_id:profiles[0].id,oferta_ids:[valid.id]};
    const externalPath=term+'/horario/clases-externas';
    assert.match((await post(externalPath,{...choice,oferta_ids:[invalid.id]},422)).message,/deben pertenecer a la carrera/);
    await post(term+'/carga',{...choice,modalidad:'REGULAR'},422);
    await put(url+'/'+saved.id,{...initial,apellidos:'Cambio que no se guarda',oferta_id:invalid.id},422);
    assert.equal((await filtered(externalPeriod.id))[0].apellidos,edited.apellidos);
    const details={...initial,apellidos:edited.apellidos};
    await put(url+'/'+saved.id,{...details,oferta_id:otherGroup.id});
    const [firstLink]=(await filtered(externalPeriod.id))[0].clases;
    await put(url+'/'+saved.id,{...details,asignacion_id:firstLink.asignacion_id,oferta_id:valid.id});
    const [linked]=(await filtered(externalPeriod.id))[0].clases;
    assert.equal(linked.asignacion_id,firstLink.asignacion_id);
    assert.deepEqual([linked.oferta_id,linked.grupo_id,linked.codigo],[valid.id,valid.grupo_id,'CPG-EXT']);
    const assignment={id:linked.asignacion_id};
    const another={...initial,nombres:'Rosa',apellidos:'Prueba Grupo A',identificacion:'00000901'};
    await post(url,{...another,oferta_id:valid.id},409);
    const registered=await post(url,{...another,oferta_id:otherGroup.id});
    const reloaded=(await get(url+'?periodo_id='+externalPeriod.id)).items.find((person) => person.id===registered.id);
    assert.deepEqual(reloaded.clases.map((a) => [a.oferta_id,a.grupo_id]),[[otherGroup.id,otherGroup.grupo_id]]);
    const nextChoice={...choice,docente_periodo_id:profiles[1].id};
    await post(externalPath,nextChoice,422);
    await put(url+'/'+saved.id,{...initial,apellidos:edited.apellidos,carrera_id:eiib.id},409);
    const proposal=await post(term+'/propuesta',{alcance:'CPG'},200);
    const sessions=proposal.sesiones.filter((s) => s.asignacion_id===assignment.id);
    assert.ok(sessions.length);
    assert.ok(sessions.every((s) => s.docente_id===saved.id && s.grupos.includes(valid.grupo_id)));
    assert.equal(sessions.reduce((hours,s) => hours+s.fin-s.inicio,0),2);
    await post(term+'/aplicar-propuesta',proposal,200);
    const schedule=await get(term+'/horario');
    assert.ok(schedule.sesiones.some((s) => s.asignacion_id===assignment.id && s.docente_id===saved.id));
    assert.ok(schedule.sesiones.some((s) => s.docente_id===registered.id && s.grupos.includes(otherGroup.grupo_id)));
    const after=await get(term+'/carga');
    assert.deepEqual(after.docentes,before.docentes);
    assert.deepEqual(after.asignaciones,before.asignaciones);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(await exportLoad(externalPeriod.id));
    for (const [index,sheet] of book.worksheets.entries()) {
      sheet.eachRow((row) => assert.notEqual(row.getCell([4,6,5][index]).value,edited.nombre_completo));
    }
  });
  await run('el vínculo externo de Estadística General entra en ambos alcances de Educación Inicial',async () => {
    const term=(await get('/periodos')).find((p) => p.anio===2026 && p.semestre===2);
    const url='/periodos/'+term.id;
    const subject=await post('/catalogos/asignaturas/ficha',{periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo,
      codigo:'AGG10',nombre:'Estadística General',ciclo:3,teoria:2,practica:2,laboratorio:0,ofertada:true});
    const offer=(await get(url+'/carga')).ofertas.find((o) => o.asignatura_id===subject.id);
    assert.deepEqual([offer.carrera,offer.ciclo,offer.seccion,offer.horas],['EIIB',3,'UNICO',4]);
    const basic=(await list('departamentos')).items.find((d) => d.nombre==='Ciencias Básicas');
    const teacher=await post('/catalogos/docentes-externos',{nombres:'Franklin',apellidos:'Cuchillo Valverde',
      periodo_id:term.id,carrera_id:eiib.id,departamento_id:basic.id,oferta_id:offer.id});
    const schedule=await get(url+'/horario');
    const id=schedule.ofertas.find((item) => item.id===offer.id).asignacion_id;
    for (const scope of ['TODAS','EIIB']) {
      const proposal=await post(url+'/propuesta',{alcance:scope},200);
      const sessions=proposal.sesiones.filter((s) => s.asignacion_id===id);
      assert.equal(sessions.reduce((hours,s) => hours+s.fin-s.inicio,0),4);
      assert.ok(sessions.every((s) => s.docente_id===teacher.id && s.grupos.includes(offer.grupo_id) && s.ambiente_id));
      for (const session of sessions) {
        assert.ok(!proposal.sesiones.some((other) => other!==session && other.dia===session.dia && other.inicio<session.fin && session.inicio<other.fin &&
          (other.docentes.includes(teacher.id) || other.grupos.some((group) => session.grupos.includes(group)) || other.ambiente_id===session.ambiente_id)));
      }
    }
    const politics=await post(url+'/propuesta',{alcance:'CPG'},200);
    assert.ok(!politics.avance.some((a) => a.id===id));
    assert.ok(!(await get(url+'/carga')).asignaciones.some((a) => a.id===id));
  });
  await run('El cuadro y Excel 2026-II emiten una fila por fusión',async () => {
    const term=(await get('/periodos')).find((p) => p.anio===2026 && p.semestre===2);
    const url='/periodos/'+term.id;
    const teacher=await post(url+'/personal',{nombres:'Mg. Docente',apellidos:'De prueba',tipo:'CONTRATADO',jornada:32,
      categoria:'DCB1',codigo_personal:'C 32 Hrs',situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id});
    const courses=[['AEI42','Planificación curricular para el nivel inicial',10],['EI501','Teoría del Diseño Curricular II',5],
      ['EI804','Actividades',8],['AEI53','Fundamentación y diseño de materiales curriculares',5],
      ['AEI43','Didáctica y estrategias de enseñanza',4],['EI302','Didáctica de la Estimulación I',3]];
    for (const [codigo,nombre,ciclo] of courses) {
      await post('/catalogos/asignaturas/ficha',{periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo,codigo,nombre,ciclo,
        creditos:4,teoria:2,practica:4,laboratorio:0,ofertada:true});
    }
    const load=await get(url+'/carga');
    const byCode=(codigo) => load.ofertas.find((o) => o.codigo===codigo);
    const [aei,ei,directed,regular,principal,reference]=courses.map(([code]) => byCode(code));
    const fusion=await post(url+'/fusiones',{asignatura_ids:[aei.asignatura_id,ei.asignatura_id],
      resolucion_id:resolution.id,horas_compartidas:6});
    const assignment={docente_periodo_id:teacher.ficha.id};
    await post(url+'/carga',{...assignment,oferta_ids:[regular.id],modalidad:'REGULAR'});
    await post(url+'/carga',{...assignment,oferta_ids:[aei.id,ei.id],modalidad:'FUSION',fusion_id:fusion.id});
    await post(url+'/carga',{...assignment,oferta_ids:[directed.id],modalidad:'DIRIGIDO',horas_asignadas:2});
    const fusionTeacher=await post(url+'/personal',{nombres:'Mg. Prueba',apellidos:'Fusión',tipo:'CONTRATADO',jornada:32,
      situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id});
    const fourHours=await post(url+'/fusiones',{asignatura_ids:[principal.asignatura_id,reference.asignatura_id],
      resolucion_id:resolution.id,horas_compartidas:4});
    await post(url+'/carga',{docente_periodo_id:fusionTeacher.ficha.id,oferta_ids:[principal.id,reference.id],
      modalidad:'FUSION',fusion_id:fourHours.id});
    const preview=await get(url+'/reportes/carga');
    const previewTeacher=preview.hojas.find((sheet) => sheet.nombre==='Educación Inicial').docentes.find((d) => d.id===fusionTeacher.ficha.id);
    assert.deepEqual(previewTeacher.filas.map((r) => [r.codigo,r.grupo,r.horas]),[['AEI43','III\nFUSION\nEI302',4]]);
    assert.equal(previewTeacher.total,4);
    const config={universidad:'Universidad Nacional Micaela Bastidas de Apurímac',facultad:'Educación y Ciencias Sociales',departamento:'Educación y Ciencia Política'};
    await put('/configuracion',config);
    const bytes=await exportLoad(term.id);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(bytes);
    const [ordinary,initial,politics]=book.worksheets;
    assert.deepEqual(ordinary.model.merges.filter((m) => /^A[1-4]:/.test(m)),['A1:O1','A2:O2','A3:O3','A4:O4']);
    assert.deepEqual(initial.model.merges.filter((m) => /^B[1-4]:/.test(m)),['B1:P1','B2:P2','B3:P3','B4:P4']);
    assert.deepEqual(politics.model.merges,['A1:P1','A2:P2']);
    assert.equal(ordinary.getCell('A1').value,ordinary.getCell('A2').value);
    assert.equal(ordinary.getCell('A3').value,'CARGA ACADÉMICA SEMESTRE ACADÉMICO 2026-II');
    assert.match(ordinary.getCell('A4').value,/^DOCENTES ORDINARIOS/);
    const initialTitles=[1,2,3,4].map((row) => initial.getCell('B'+row));
    assert.deepEqual(initialTitles.map((cell) => cell.value),[
      'UNIVERSIDAD NACIONAL MICAELA BASTIDAS DE APURÍMAC',
      'FACULTAD DE EDUCACIÓN Y CIENCIAS SOCIALES - DEPARTAMENTO DE EDUCACIÓN Y CIENCIA POLÍTICA',
      'PROPUESTA DE LA CARGA ACADEMICA DE DOCENTES DE LA ESCUELA PROFESIONAL DE EDUCACION INICIAL INTERCULTURAL BILINGÜE PRIMERA Y SEGUNDA INFANCIA',
      'SEMESTRE ACADÉMICO 2026-II',
    ]);
    assert.ok(initialTitles.every((cell) => cell.alignment.horizontal==='center'));
    assert.match(politics.getCell('A3').value,/CIENCIA POLITICA Y GOBERNABILIDAD/);
    assert.equal(politics.getCell('A4').value,'CARGA ACADÉMICA SEMESTRE 2026-II');
    assert.equal(politics.getCell('P4').alignment.horizontal,'centerContinuous');
    assert.deepEqual([6,7,8,9].map((n) => ['G','H','I','N'].map((c) => initial.getCell(c+n).value)),[
      [regular.codigo,'V',regular.nombre,6],[aei.codigo,'V\nFUSION\nEI501',aei.nombre,6],
      [directed.codigo,'DIRIGIDO',directed.nombre,2],[principal.codigo,'III\nFUSION\nEI302',principal.nombre,4],
    ]);
    assert.equal(initial.rowCount,9);
    const { wrapText,horizontal }=initial.getCell('H9').alignment;
    assert.deepEqual([wrapText,horizontal],[true,'center']);
    assert.ok(initial.getRow(9).height>=54);
    assert.deepEqual(initial.getCell('O6').value,{formula:'SUM(N6,N7,N8)',result:14});
    assert.deepEqual(initial.getCell('O9').value,{formula:'SUM(N9)',result:4});
    const dir=await mkdtemp(join(tmpdir(),'carga-excel-original-'));
    const sample=join(dir,'carga-academica-prueba-2026-II.xlsx');
    await writeFile(sample,bytes);
    console.log('Excel de prueba 2026-II:',sample);
  });
  await run('período cerrado e histórico preservado al editar el catálogo',async () => {
    await post(base+'/cerrar',{},200);
    const before=await get(base+'/reportes/carga');
    await put('/configuracion',{ universidad:'Universidad de prueba', facultad:'Facultad de prueba', departamento:'Departamento de prueba' });
    const edited=await get('/catalogos/docentes/'+teacher.docente_id);
    await put('/catalogos/docentes/'+edited.id,{...edited,nombres:'Nombre actualizado'});
    assert.deepEqual(await get(base+'/reportes/carga'),before);
    await remove(base+'/horario/'+schedule.sesiones[0].id,{},409);
  });
  await run('eliminación definitiva de EI501 confirma el impacto y limpia las referencias',async () => {
    const term=(await get('/periodos')).find((p) => p.anio===2026 && p.semestre===2);
    const url='/periodos/'+term.id;
    const before=await get(url+'/carga');
    const target=before.ofertas.find((offer) => offer.codigo==='EI501');
    const partner=before.ofertas.find((offer) => offer.codigo==='AEI42');
    const fusionAssignment=before.asignaciones.find((a) => a.id===target.asignacion_id);
    const historical=await post('/periodos',{nombre:'2048-II',copiar_desde:term.id});
    const pastUrl='/periodos/'+historical.id;
    const previous=await get(pastUrl+'/carga');
    const pastOffer=previous.ofertas.find((offer) => offer.asignatura_id===target.asignatura_id);
    const pastTeacher=await post(pastUrl+'/personal',{nombre_completo:'Docente de semestre cerrado',tipo:'NOMBRADO',jornada:32,
      situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
    const pastAssignment=await post(pastUrl+'/carga',{docente_periodo_id:pastTeacher.ficha.id,oferta_ids:[pastOffer.id],modalidad:'REGULAR'});
    const block={tipo:'CLASE',ambiente_id:room.id,dia:1,inicio:14,fin:16};
    await post(pastUrl+'/horario',{...block,asignacion_id:pastAssignment.id});
    const closed={carga:await get(pastUrl+'/carga'),horario:await get(pastUrl+'/horario'),institucion:await get('/configuracion')};
    closed.carga.periodo.estado='CERRADO';
    closed.horario.periodo.estado='CERRADO';
    await db.query("UPDATE public.periodo_academico SET estado='FINALIZADO',encabezado=$2 WHERE id=$1",{bind:[historical.id,JSON.stringify(closed)]});
    const path='/catalogos/asignaturas/'+target.asignatura_id;
    const impactPath=path+'/impacto-eliminacion';
    const preview=await get(impactPath);
    assert.equal(preview.asignatura.codigo,'EI501');
    assert.deepEqual(preview.periodos.map((p) => p.id),[term.id,historical.id]);
    assert.deepEqual(preview.fusiones.map((f) => f.id),[fusionAssignment.fusion_id]);
    assert.deepEqual(preview.ofertasLiberadas.map((o) => o.codigo),['AEI42']);
    assert.equal((await get(path)).id,target.asignatura_id);
    assert.deepEqual(await get(url+'/carga'),before);
    const added=await post(url+'/horario',{...block,asignacion_id:fusionAssignment.id});
    await remove(path,{revision:preview.revision},409);
    assert.equal((await get(path)).id,target.asignatura_id);
    const confirmed=await get(impactPath);
    assert.equal(confirmed.bloques.length,2);
    await remove(path,{revision:confirmed.revision});
    const [[removed]]=await db.query(`SELECT EXISTS (SELECT 1 FROM public.asignatura WHERE id=$1) materia,
      EXISTS(SELECT 1 FROM public.fusion WHERE id=$2) fusion,
      EXISTS(SELECT 1 FROM public.ocupacion_docente WHERE sesion_id=$3) ocupacion_docente,
      EXISTS(SELECT 1 FROM public.ocupacion_grupo WHERE sesion_id=$3) ocupacion_grupo`,
    {bind:[target.asignatura_id,fusionAssignment.fusion_id,added.id]});
    assert.deepEqual(Object.values(removed),[false,false,false,false]);
    for (const period of [term,historical]) {
      const periodUrl='/periodos/'+period.id;
      const load=await get(periodUrl+'/carga');
      assert.ok(!load.ofertas.some((o) => o.asignatura_id===target.asignatura_id));
      assert.ok(!load.pendientes.some((issue) => issue.asignatura_id===target.asignatura_id));
      const timetable=await get(periodUrl+'/horario');
      assert.ok(!timetable.sesiones.some((s) => confirmed.bloques.some((b) => b.id===s.id)));
      const excel=new ExcelJS.Workbook();
      await excel.xlsx.load(await exportLoad(period.id));
      for(const sheet of excel.worksheets) sheet.eachRow((row) => row.eachCell((cell) => assert.ok(!cell.text.includes('EI501'))));
    }
    const remaining=await get(url+'/carga');
    assert.equal(remaining.ofertas.find((o) => o.id===partner.id).asignacion_id,null);
    assert.equal(remaining.docentes.find((d) => d.id===fusionAssignment.docente_periodo_id).horas_asignadas,8);
    assert.equal((await get('/catalogos/asignaturas/'+partner.asignatura_id)).id,partner.asignatura_id);
  });
  await run('suspensión semestral externa, sesiones fijas y eliminación transaccional con impacto',async()=>{
    const url='/catalogos/docentes-externos';
    const basic=(await get('/catalogos/departamentos?ambito=externo')).items.find(d=>d.nombre==='Ciencias Básicas');
    const term=await post('/periodos',{nombre:'2060-I'});
    const next=await post('/periodos',{nombre:'2060-II'});
    const base='/periodos/'+term.id, historical='/periodos/'+next.id;
    const fields={periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo,codigo:'EXT-LIFECYCLE',nombre:'Clase externa de prueba',
      ciclo:3,creditos:4,teoria:2,practica:2,laboratorio:0,ofertada:true};
    const subject=await post('/catalogos/asignaturas/ficha',fields);
    await put('/catalogos/asignaturas/ficha/'+subject.id,{...fields,periodo_id:next.id});
    const otherSubject=await post('/catalogos/asignaturas/ficha',{...fields,codigo:'EXT-OTHER',nombre:'Clase que se conserva',ciclo:5});
    const firstOffer=(await get(base+'/carga')).ofertas.find(o=>o.asignatura_id===subject.id);
    const nextOffer=(await get(historical+'/carga')).ofertas.find(o=>o.asignatura_id===subject.id);
    const otherOffer=(await get(base+'/carga')).ofertas.find(o=>o.asignatura_id===otherSubject.id);
    const person={nombres:'Mg. Ciclo',apellidos:'Externo',departamento_id:basic.id,carrera_id:eiib.id,periodo_id:term.id};
    const teacher=await post(url,{...person,oferta_id:firstOffer.id});
    await put(url+'/'+teacher.id,{...person,periodo_id:next.id,oferta_id:nextOffer.id});
    const other=await post(url,{...person,nombres:'Mg. Otra',apellidos:'Persona',oferta_id:otherOffer.id});
    const read=async period=>(await get(url+'?periodo_id='+period)).items.find(d=>d.id===teacher.id);
    const profile=await read(term.id);
    const assignment=profile.clases[0].asignacion_id;
    const original=await post(base+'/propuesta',{alcance:'EIIB'},200);
    await post(base+'/aplicar-propuesta',original,200);
    const saved=(await get(base+'/horario')).sesiones.filter(s=>s.asignacion_id===assignment);
    assert.ok(saved.length);
    const path=url+'/'+teacher.id+'/suspension';
    await put(path,{periodo_id:term.id,suspendido:'true'},422);
    await put(path,{periodo_id:term.id,suspendido:true});
    assert.equal((await read(term.id)).suspendido,true);
    assert.equal((await read(next.id)).suspendido,false);
    assert.deepEqual((await read(term.id)).clases,profile.clases);
    assert.deepEqual((await get(base+'/horario')).sesiones.filter(s=>s.asignacion_id===assignment),saved);
    await post(base+'/aplicar-propuesta',original,409);
    await post(base+'/horario/clases-externas',{docente_periodo_id:profile.ficha_id,oferta_ids:[firstOffer.id]},422);
    await post(base+'/horario',{tipo:'CLASE',asignacion_id:assignment,ambiente_id:saved[0].ambiente_id,dia:5,inicio:7,fin:8},422);
    await put(url+'/'+teacher.id,{...person,nombres:'Mg. Ciclo Editado',suspendido:false});
    assert.equal((await read(term.id)).suspendido,true);
    const partial=await post(base+'/propuesta',{alcance:'TODAS'},200);
    assert.ok(!partial.sesiones.some(s=>s.asignacion_id===assignment));
    await post(base+'/aplicar-propuesta',partial,200);
    assert.deepEqual((await get(base+'/horario')).sesiones.filter(s=>s.asignacion_id===assignment),saved.map(s=>({...s,nombres:'Mg. Ciclo Editado'})));
    await put(path,{periodo_id:term.id,suspendido:false});
    const reactivated=await post(base+'/propuesta',{alcance:'EIIB'},200);
    assert.ok(reactivated.sesiones.some(s=>s.asignacion_id===assignment));
    const nextProposal=await post(historical+'/propuesta',{alcance:'EIIB'},200);
    await post(historical+'/aplicar-propuesta',nextProposal,200);
    await post(historical+'/carga-completa',{},200);
    await post(historical+'/cerrar',{},200);
    const target=url+'/'+teacher.id, preview=await get(target+'/impacto-eliminacion');
    assert.equal(preview.fichas.length,2);
    assert.equal(preview.asignaciones.length,2);
    assert.ok(preview.periodos.some(p=>p.id===next.id && p.estado==='FINALIZADO'));
    assert.ok(preview.bloques.length>=2);
    assert.equal((await get(target)).id,teacher.id); // Consultar/cancelar no elimina.
    await put(target,{...person,nombres:'Mg. Cambió el impacto'});
    await remove(target,{revision:preview.revision},409);
    const confirmed=await get(target+'/impacto-eliminacion');
    const otherSessions=(await get(base+'/horario')).sesiones.filter(s=>s.docente_id===other.id);
    await remove(target,{revision:confirmed.revision});
    const [[counts]]=await db.query(`SELECT
      (SELECT count(*)::int FROM public.docente WHERE id=$1) docente,
      (SELECT count(*)::int FROM public.docente_periodo WHERE docente_id=$1) fichas,
      (SELECT count(*)::int FROM public.asignacion_carga WHERE docente_id=$1) asignaciones,
      (SELECT count(*)::int FROM public.sesion_horario WHERE docente_id=$1) sesiones,
      (SELECT count(*)::int FROM public.ocupacion_docente WHERE docente_id=$1) ocupaciones`,{bind:[teacher.id]});
    assert.deepEqual(Object.values(counts),[0,0,0,0,0]);
    assert.equal((await get(url+'/'+other.id)).id,other.id);
    assert.equal((await get('/catalogos/asignaturas/'+subject.id)).id,subject.id);
    assert.equal((await get('/catalogos/departamentos/'+basic.id)).id,basic.id);
    assert.equal((await get('/catalogos/carreras/'+eiib.id)).id,eiib.id);
    assert.deepEqual((await get(base+'/horario')).sesiones.filter(s=>s.docente_id===other.id),otherSessions);
    for (const periodUrl of [base,historical]) {
      const schedule=await get(periodUrl+'/horario');
      assert.ok(!schedule.docentes.some(d=>d.docente_id===teacher.id));
      assert.ok(!schedule.sesiones.some(s=>s.docentes.includes(teacher.id)));
      assert.equal(schedule.ofertas.find(o=>o.asignatura_id===subject.id).asignacion_id,null);
    }
    const internal=(await list('docentes')).items[0];
    await check(api.get('/api'+url+'/'+internal.id+'/impacto-eliminacion'),404);
    await remove(url+'/'+internal.id,{revision:confirmed.revision},404);
  });
  await run('docentes únicos por DNI o identidad sin DNI, incluidos inactivos y solicitudes simultáneas',async()=>{
    const term=await post('/periodos',{nombre:'2062-I'});
    const path='/periodos/'+term.id+'/personal';
    const fields={nombres:'Mg. Única',apellidos:'Validación Personal',identificacion:'00123456',tipo:'NOMBRADO',
      jornada:32,situacion:'DOCENCIA',categoria:'Principal',codigo_personal:'N',carrera_referencia_id:eiib.id};
    const person=await post(path,fields);
    assert.equal((await post(path,{...fields,nombres:'Nombre distinto'},409)).message,'El docente ya existe');
    assert.equal((await post('/catalogos/docentes/comprobar-duplicado',{...fields,identificacion:' 0012 3456 '},409)).message,'El docente ya existe');
    await post('/catalogos/docentes/comprobar-duplicado',{...fields,id:person.persona.id},200);
    assert.equal((await put(path+'/'+person.persona.id,fields)).persona.id,person.persona.id);
    for (const nombres of [' ÚNICA  ','Lic. Única','Dr. Única','Dra. Mg. Única']) {
      assert.equal((await post(path,{...fields,nombres,apellidos:' VALIDACIÓN   PERSONAL ',identificacion:''},409)).message,'El docente ya existe');
    }
    const inactive=await cat('docentes',{nombres:'Dr. Persona',apellidos:'Inactiva Conservada',identificacion:'00002222',activo:false});
    assert.equal((await post(path,{...fields,nombres:'Persona',apellidos:'Inactiva Conservada',identificacion:''},409)).message,'El docente ya existe');
    assert.equal((await cat('docentes',{nombres:'Otra',apellidos:'Persona',identificacion:'00002222'},409)).message,'El docente ya existe');
    await put(path+'/'+person.persona.id,{...fields,nombres:'Persona',apellidos:'Inactiva Conservada',identificacion:''},409);
    assert.equal((await get('/catalogos/docentes/'+inactive.id)).activo,false);

    for (const identificacion of ['', '00009999']) {
      const candidate={...fields,nombres:'Lic. Simultánea',apellidos:identificacion ? 'Con Documento Simultáneo' : 'Sin Documento Simultáneo',identificacion};
      const results=await Promise.all([api.post('/api'+path).send(candidate),
        api.post('/api'+path).send({...candidate,nombres:'Dra. Simultánea'})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      assert.equal(results.find(r=>r.status===409).body.message,'El docente ya existe');
      const [[count]]=await db.query('SELECT count(*)::int total FROM public.docente WHERE apellidos=$1',{bind:[candidate.apellidos]});
      assert.equal(count.total,1);
    }
    // Simula duplicados históricos: se detectan, pero nunca se borran ni combinan.
    const [legacy]=await db.query(`INSERT INTO public.docente(nombres,apellidos,nombre_completo,activo)
      VALUES ('Mg. Histórica','Duplicada','Mg. Histórica Duplicada',true),
        ('Dra. HISTÓRICA','DUPLICADA','Dra. HISTÓRICA DUPLICADA',false) RETURNING id`);
    await post(path,{...fields,nombres:'Histórica',apellidos:'Duplicada',identificacion:''},409);
    const [[preserved]]=await db.query('SELECT count(*)::int total FROM public.docente WHERE id=ANY($1::bigint[])',{bind:[legacy.map(p=>p.id)]});
    assert.equal(preserved.total,2);
  });
  await run('eliminación real del docente, impacto, concurrencia y conservación de registros compartidos',async()=>{
    const term=await post('/periodos',{nombre:'2063-I'}), next=await post('/periodos',{nombre:'2063-II'});
    const base='/periodos/'+term.id, other='/periodos/'+next.id;
    const fields={periodo_id:term.id,carrera_id:eiib.id,plan:planE.codigo,codigo:'DEL-DOCENTE',nombre:'Asignatura conservada',
      ciclo:3,creditos:4,teoria:2,practica:2,laboratorio:0,ofertada:true};
    const subject=await post('/catalogos/asignaturas/ficha',fields);
    await put('/catalogos/asignaturas/ficha/'+subject.id,{...fields,periodo_id:next.id});
    const partner=await post('/catalogos/asignaturas/ficha',{...fields,codigo:'DEL-PAREJA',nombre:'Pareja conservada',ciclo:1});
    const ownOffers=(await get(base+'/carga')).ofertas.filter(o=>[subject.id,partner.id].includes(o.asignatura_id));
    const nextOffer=(await get(other+'/carga')).ofertas.find(o=>o.asignatura_id===subject.id);
    const profile={nombres:'Dra. Eliminación',apellidos:'Interna Prueba',tipo:'NOMBRADO',jornada:32,situacion:'DOCENCIA',carrera_referencia_id:eiib.id};
    const teacher=await post(base+'/personal',profile);
    const jp=await put(other+'/personal/'+teacher.persona.id,{...profile,tipo:'JP',carrera_reporte_id:eiib.id,horas_cumplimiento:32});
    const activity=await cat('actividades-jp',{docente_periodo_id:jp.ficha.id,descripcion:'Actividad que se elimina',horas:2});
    const remaining=await post(other+'/personal',{...profile,nombres:'Mg. Conservación',apellidos:'Otra Persona'});
    const authorization=await post(base+'/fusiones',{asignatura_ids:[subject.id,partner.id],resolucion_id:resolution.id,horas_compartidas:4});
    const assigned=await post(base+'/carga',{docente_periodo_id:teacher.ficha.id,modalidad:'FUSION',fusion_id:authorization.id,oferta_ids:ownOffers.map(o=>o.id)});
    const shared=await post(other+'/carga',{docente_periodo_id:remaining.ficha.id,modalidad:'REGULAR',oferta_ids:[nextOffer.id],jp_ids:[jp.ficha.id]});
    const block=await post(base+'/horario',{tipo:'CLASE',asignacion_id:assigned.id,ambiente_id:room.id,dia:1,inicio:7,fin:9});
    const keptBlock=await post(other+'/horario',{tipo:'CLASE',asignacion_id:shared.id,ambiente_id:room.id,dia:1,inicio:7,fin:9});
    const snapshot={carga:await get(base+'/carga'),horario:await get(base+'/horario'),institucion:await get('/configuracion')};
    snapshot.carga.periodo.estado='CERRADO';snapshot.horario.periodo.estado='CERRADO';
    await db.query("UPDATE public.periodo_academico SET estado='FINALIZADO',encabezado=$2 WHERE id=$1",{bind:[term.id,JSON.stringify(snapshot)]});
    const target='/catalogos/docentes/'+teacher.persona.id;
    const preview=await get(target+'/impacto-eliminacion');
    assert.equal(preview.fichas.length,2);
    assert.deepEqual(preview.asignaciones.map(a=>a.id).sort(),[assigned.id,activity.id].sort());
    assert.deepEqual(preview.bloques.map(s=>s.id),[block.id]);
    assert.deepEqual(preview.participaciones.map(a=>a.id),[shared.id]);
    assert.deepEqual(preview.periodos.map(p=>p.id),[term.id,next.id]);
    // Consultar/cancelar no altera ninguna tabla ni el horario.
    assert.equal((await get(target)).id,teacher.persona.id);
    assert.deepEqual(await get(base+'/horario'),snapshot.horario);
    await remove(target,{},409);
    await put(other+'/personal/'+teacher.persona.id,{...profile,nombres:'Dra. Eliminación Modificada',tipo:'JP',carrera_reporte_id:eiib.id,horas_cumplimiento:32});
    await remove(target,{revision:preview.revision},409);
    const confirmed=await get(target+'/impacto-eliminacion');
    await remove(target,{revision:confirmed.revision});
    await check(api.get('/api'+target),404);
    const [[counts]]=await db.query(`SELECT
      (SELECT count(*)::int FROM public.docente WHERE id=$1) docente,
      (SELECT count(*)::int FROM public.docente_periodo WHERE docente_id=$1) fichas,
      (SELECT count(*)::int FROM public.asignacion_carga WHERE docente_id=$1) asignaciones,
      (SELECT count(*)::int FROM public.sesion_horario WHERE docente_id=$1) sesiones,
      (SELECT count(*)::int FROM public.ocupacion_docente WHERE docente_id=$1) ocupaciones`,{bind:[teacher.persona.id]});
    assert.deepEqual(Object.values(counts),[0,0,0,0,0]);
    assert.ok(!(await list('docentes')).items.some(d=>d.id===teacher.persona.id));
    const current=await get(other+'/horario');
    assert.equal(current.asignaciones.find(a=>a.id===shared.id).horas,4);
    assert.deepEqual(current.asignaciones.find(a=>a.id===shared.id).jp_ids,[]);
    const saved=current.sesiones.find(s=>s.id===keptBlock.id);
    assert.ok(saved);
    assert.deepEqual(saved.docentes,[remaining.persona.id]);
    for(const url of [base,other]) {
      const load=await get(url+'/carga'), schedule=await get(url+'/horario');
      assert.ok(!load.docentes.some(d=>d.docente_id===teacher.persona.id));
      assert.ok(!schedule.docentes.some(d=>d.docente_id===teacher.persona.id));
      assert.ok(!schedule.sesiones.some(s=>s.docentes.includes(teacher.persona.id)));
    }
    assert.ok((await get(base+'/carga')).ofertas.every(o=>o.asignacion_id==null));
    for(const course of [subject,partner]) assert.equal((await get('/catalogos/asignaturas/'+course.id)).id,course.id);
    assert.ok((await get(base+'/fusiones')).some(f=>f.id===authorization.id));
    assert.equal((await get('/catalogos/docentes/'+remaining.persona.id)).id,remaining.persona.id);
    assert.equal((await get('/catalogos/carreras/'+eiib.id)).id,eiib.id);

    // El mismo borrado definitivo también admite registros previamente inactivos.
    const inactive=await cat('docentes',{nombres:'Registro',apellidos:'Inactivo Eliminable',activo:false});
    const inactivePath='/catalogos/docentes/'+inactive.id;
    const impact=await get(inactivePath+'/impacto-eliminacion');
    assert.equal(impact.docente.activo,false);
    await remove(inactivePath,{revision:impact.revision});
    await check(api.get('/api'+inactivePath),404);
  });
  await run('CSV idempotente conserva diferencias y separa el mismo código entre carreras',async()=>{
    const {importCourses}=await import('../src/services/course-import.service.js');
    const term=await post('/periodos',{nombre:'2064-I'});
    const input={codigo:'CSV-COMPARTIDO',ciclo:'III',nombre:'Curso CSV',escuela_profesional:eiib.nombre,malla:'Nueva CSV',creditos:'3',horas_teoria:'2',horas_practica:'2',horas_laboratorio:'0',no_aplica_laboratorio:true};
    const records=[input,{...input,ciclo:'IV',escuela_profesional:cpg.nombre}];
    assert.equal((await importCourses(records,{periodId:term.id,dryRun:true})).insertados.length,2);
    const first=await importCourses(records,{periodId:term.id});assert.equal(first.insertados.length,2);
    const again=await importCourses(records,{periodId:term.id});assert.equal(again.insertados.length,0);assert.equal(again.existentes.length,2);
    const different=await importCourses([{...input,horas_teoria:'3'}],{periodId:term.id});assert.equal(different.diferencias.length,1);
    const load=await get('/periodos/'+term.id+'/carga');assert.equal(load.asignaciones.length,0);assert.equal(load.ofertas.length,2);
    assert.deepEqual(load.ofertas.map(o=>o.horas),[4,4]);
    await assert.rejects(importCourses([{...input,creditos:'3.96'}],{periodId:term.id}),/entero/);
  });
  await run('Word: preview, celdas combinadas, fijos, pendientes, especialidades, finalización y carga idempotente',async()=>{
    const term=await post('/periodos',{nombre:'2065-I'}),base='/periodos/'+term.id;
    const fields={periodo_id:term.id,carrera_id:eiib.id,plan:'Nueva Word',ciclo:1,creditos:2,teoria:1,practica:1,laboratorio:0,ofertada:true};
    for(const [codigo,nombre,ciclo] of [['TST1','Curso fijo',1],['TST2','Curso pendiente',1],['TST4','Otro curso pendiente',1],['TST3','Clase previa',3]])await post('/catalogos/asignaturas/ficha',{...fields,codigo,nombre,ciclo});
    const fixed=await post(base+'/personal',{nombres:'Dr. Fijo',apellidos:'Prueba',tipo:'NOMBRADO',jornada:32,situacion:'DOCENCIA',carrera_referencia_id:eiib.id});
    const busy=await post(base+'/personal',{nombres:'Mg. Ocupado',apellidos:'Prueba Word',tipo:'CONTRATADO',jornada:32,situacion:'DOCENCIA',carrera_referencia_id:eiib.id,carrera_reporte_id:eiib.id});
    const offers=(await get(base+'/carga')).ofertas,find=code=>offers.find(o=>o.codigo===code);
    const previous=await post(base+'/carga',{docente_periodo_id:fixed.ficha.id,modalidad:'REGULAR',oferta_ids:[find('TST1').id]});
    const occupied=await post(base+'/carga',{docente_periodo_id:busy.ficha.id,modalidad:'REGULAR',oferta_ids:[find('TST3').id]});
    await post(base+'/horario',{tipo:'CLASE',asignacion_id:occupied.id,ambiente_id:alternate.id,dia:2,inicio:7,fin:9});
    const classroom=await cat('ambientes',{codigo:'TEST-301',nombre:'Aula Word',ubicacion:'Test',tipo:'AULA'});
    const word=await makeWord();
    const upload=()=>api.post('/api'+base+'/importaciones/word?carrera_id='+eiib.id).set('Content-Type','application/vnd.openxmlformats-officedocument.wordprocessingml.document').set('X-Filename','horario-prueba.docx').send(word);
    const preview=await check(upload(),200);assert.equal(preview.confirmado,false);assert.equal(preview.tablas,1);
    assert.equal((await check(upload(),200)).id,preview.id);
    const target=base+'/importaciones/'+preview.id;
    const confirmed=await post(target+'/confirmar',{},200);
    assert.equal(confirmed.materias.length,4);assert.equal(confirmed.sesiones.length,4);
    const matter=code=>confirmed.materias.find(m=>m.origen.codigo===code);
    assert.equal(matter('TST1').estado,'FIJO');assert.equal(matter('TST2').estado,'PENDIENTE');
    assert.equal(confirmed.sesiones.find(s=>s.materia_importada_id===matter('TST2').id).ambiente_id,classroom.id);
    const fixedSession=confirmed.sesiones.find(s=>s.materia_importada_id===matter('TST1').id);
    await assert.rejects(db.query('UPDATE public.horario_materia SET docente_id=$2 WHERE id=$1',{bind:[matter('TST1').id,busy.persona.id]}),
      error=>error.original?.code==='55000'||error.parent?.code==='55000');
    await assert.rejects(db.query("UPDATE public.sesion_horario SET hora_inicio=hora_inicio+interval '1 hour' WHERE id=$1",{bind:[fixedSession.id]}),
      error=>error.original?.code==='55000'||error.parent?.code==='55000');
    await post(target+'/confirmar',{},200);assert.equal((await get(target)).sesiones.length,4);
    await post(base+'/horario-importado/generar-carga',{},409);
    await post(base+'/horario-importado/finalizar',{},409);
    await put(target,{resoluciones:{}},409);
    await put(base+'/materias-importadas/'+matter('TST1').id+'/docente',{docente_id:busy.persona.id},409);
    const path=base+'/materias-importadas/'+matter('TST2').id+'/docente';
    await put(path,{docente_id:fixed.persona.id,dia:4,verificar_disponibilidad:true},422);
    await put(path,{docente_id:busy.persona.id,verificar_disponibilidad:true},409);
    const specialty=await post('/catalogos/especialidades/nueva',{nombre:'Educación Word'});
    await put('/catalogos/especialidades/docente/'+fixed.persona.id,{especialidad_ids:[specialty.id]});
    await put('/catalogos/especialidades/asignatura/'+find('TST2').asignatura_id,{especialidad_ids:[specialty.id]});
    const candidates=await get(base+'/materias-importadas/'+matter('TST2').id+'/candidatos');
    assert.equal(candidates.find(c=>c.id===fixed.persona.id).disponible,true);
    assert.equal(candidates.find(c=>c.id===busy.persona.id).disponible,false);
    await put(path,{docente_id:fixed.persona.id},422);
    await put(path,{docente_id:fixed.persona.id,verificar_disponibilidad:true});
    await put(path,{docente_id:null});assert.equal((await get(target)).materias.find(m=>m.id===matter('TST2').id).estado,'PENDIENTE');
    await put(path,{docente_id:fixed.persona.id,verificar_disponibilidad:true});
    await put(base+'/materias-importadas/'+matter('TST4').id+'/docente',{docente_id:fixed.persona.id,verificar_disponibilidad:true});
    const before=await get(target);
    assert.ok(before.sesiones.filter(s=>s.tipo==='CLASE').every(s=>s.docente_id===fixed.persona.id));
    assert.deepEqual(before.sesiones.map(s=>[s.dia,s.hora_inicio,s.hora_fin,s.ambiente_id]),confirmed.sesiones.map(s=>[s.dia,s.hora_inicio,s.hora_fin,s.ambiente_id]));
    await post(base+'/propuesta',{alcance:'TODAS'},409);
    await remove(base+'/horario/'+before.sesiones[0].id,{},409);
    await post(base+'/horario-importado/finalizar',{},200);
    await assert.rejects(db.query('UPDATE public.horario_materia SET docente_id=$2 WHERE id=$1',{bind:[matter('TST2').id,busy.persona.id]}),
      error=>error.original?.code==='55000'||error.parent?.code==='55000');
    await put(path,{docente_id:null},409);
    const generated=await post(base+'/horario-importado/generar-carga',{},200);
    assert.equal(generated.asignaciones.length,3);assert.ok(generated.asignaciones.includes(previous.id));
    assert.deepEqual((await post(base+'/horario-importado/generar-carga',{},200)).asignaciones,generated.asignaciones);
    const load=await get(base+'/carga');assert.equal(load.docentes.find(d=>d.docente_id===fixed.persona.id).horas_asignadas,6);
    const pdf=await api.post('/api'+base+'/reportes/horario/EIIB/pdf').send({});assert.equal(pdf.status,200);
    const excel=await api.get('/api'+base+'/reportes/carga.xlsx');assert.equal(excel.status,200);
  });
  await run('créditos enteros en creación, edición, API y exportación sin redondeo',async()=>{
    const term=await post('/periodos',{nombre:'2055-I'});
    const fields={periodo_id:term.id,carrera_id:eiib.id,plan:'Nueva créditos enteros',codigo:'CREDITOS-ENTEROS',
      nombre:'Validación de créditos',ciclo:1,creditos:4,teoria:2,practica:2,laboratorio:0,ofertada:true};
    for (const creditos of [3.96,'3,96']) {
      assert.match((await post('/catalogos/asignaturas/ficha',{...fields,creditos},422)).message,/entero/);
    }
    const course=await post('/catalogos/asignaturas/ficha',fields);
    for (const creditos of [3.96,'3,96']) {
      await put('/catalogos/asignaturas/ficha/'+course.id,{...fields,creditos},422);
      await cat('asignaturas',{...course,codigo:'CREDITOS-INVALIDOS',creditos},422);
      await put('/catalogos/asignaturas/'+course.id,{...course,creditos},422);
      assert.equal(Number((await get('/catalogos/asignaturas/'+course.id)).creditos),4);
    }
    const updated=await put('/catalogos/asignaturas/ficha/'+course.id,{...fields,creditos:5});
    assert.equal(Number(updated.creditos),5);
    await put('/catalogos/asignaturas/ficha/'+course.id,{...fields,creditos:4});
    assert.equal(Number((await get('/catalogos/asignaturas/'+course.id)).creditos),4);

    const [[legacy]]=await db.query(`SELECT a.id,a.codigo,a.creditos,o.periodo_id FROM public.asignatura a
      JOIN public.oferta_curso o ON o.asignatura_id=a.id JOIN public.asignacion_oferta x ON x.oferta_id=o.id
      JOIN public.periodo_academico p ON p.id=o.periodo_id WHERE p.estado='BORRADOR' AND p.encabezado IS NULL
      ORDER BY (a.codigo='E01') DESC,o.id LIMIT 1`);
    assert.ok(legacy,'Se requiere una oferta asignada en un semestre abierto, sin instantánea histórica.');
    await db.query('UPDATE public.asignatura SET creditos=3.96 WHERE id=$1',{bind:[legacy.id]});
    try {
      await assert.rejects(exportLoad(legacy.periodo_id),error=>error.status===422 && error.message.includes(legacy.codigo+' (3.96)'));
      const [[preserved]]=await db.query('SELECT creditos FROM public.asignatura WHERE id=$1',{bind:[legacy.id]});
      assert.equal(Number(preserved.creditos),3.96);
    } finally { await db.query('UPDATE public.asignatura SET creditos=$2 WHERE id=$1',{bind:[legacy.id,legacy.creditos]}); }
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(await exportLoad(legacy.periodo_id));
    for(const sheet of book.worksheets) sheet.eachRow(row=>row.eachCell(cell=>{
      if(cell.value===legacy.codigo) {
        const credit=row.getCell(Number(cell.col)+3);
        assert.equal(credit.type,ExcelJS.ValueType.Number);
        assert.ok(Number.isInteger(credit.value));
        assert.equal(credit.numFmt,'0');
      }
    }));
  });
});
