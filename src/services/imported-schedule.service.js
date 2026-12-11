import {atomic,conflict,idOf,invalid,notFound,one,periodOf,putRow,rows} from './database.js';
import {parseWordSchedule,wordKey} from './word-schedule.parser.js';
import {externalTeacherCanTeach,getOffers,getTeachingStaff,saveAssignmentForPeriod,validateCompletedContractedLoads} from './load.service.js';
import {directedAssignmentId,listDirectedCourses} from './directed-courses.service.js';
import {contractedLoad,contractedLoadIssue} from './contracted-load.js';
import {registerSemesterCourse} from './semester-course.service.js';
import {listFusions} from './fusion.service.js';
import {visibleMatter} from './schedule-fusion.service.js';
import {matchesPermittedFusion,permittedFusionsForPeriod} from './fusion-equivalences.js';
import {hasConfirmedRoom,overlaps,roomsMatch,scheduleConflicts} from './imported-schedule.rules.js';

const teacherKey=name=>wordKey(name).replace(/^(?:dr|dra|mg|mag|lic|prof|porf|ing|mtro|mtra)\s+/,'').split(' ').filter((part,index,all)=>index===0||part!==all[index-1]).join(' ');
const clock=hour=>{const minutes=Math.round(hour*60);return String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');};
const sectionKey=value=>{
 const key=wordKey(value);
 return ['','unico','unica','regular'].includes(key)?'':key;
};
export const writableImportPeriod=async(period,tx)=>{
 const p=await periodOf(period,tx,true);
 if((await one('SELECT horario_estado FROM public.periodo_academico WHERE id=$1',[p.id],tx)).horario_estado==='FINALIZADO')conflict('El horario está finalizado y protegido.');
 return p;
};
const context=async(period,tx)=>({ofertas:await getOffers(period,tx),docentes:await getTeachingStaff(period,tx,true),fusiones:await listFusions(period,tx),
 grupos:await rows(`SELECT g.*,p.codigo malla,c.codigo carrera,c.id carrera_id FROM public.grupo_academico g JOIN public.plan_estudio p ON p.id=g.plan_id JOIN public.carrera c ON c.id=p.carrera_id WHERE g.periodo_id=$1`,[period],tx),
 grupos_importados:await rows(`SELECT g.*,c.codigo carrera,c.nombre carrera_nombre,c.id carrera_id
  FROM public.horario_grupo_importado g JOIN public.carrera c ON c.id=g.carrera_id WHERE g.periodo_id=$1
  ORDER BY c.codigo,g.ciclo,g.etiqueta`,[period],tx),
 ambientes:await rows('SELECT id,codigo,nombre,activo,carrera_exclusiva_id carrera_id FROM public.ambiente',[],tx)});
const hasSharedCodes=unit=>Boolean(unit.codigos_compartidos||unit.electivo_compartido);
const wordCatalog=(period,career,tx)=>rows(`WITH fichas AS (
  SELECT id,plan_id,codigo,nombre,ciclo,creditos,horas_teoria,horas_practica,horas_laboratorio
  FROM public.asignatura_semestral WHERE periodo_id=$2 AND activa
  UNION ALL SELECT a.id,a.plan_id,a.codigo,a.nombre,a.ciclo,a.creditos,a.horas_teoria,a.horas_practica,a.horas_laboratorio
  FROM public.asignatura a WHERE a.activa AND NOT EXISTS (
    SELECT 1 FROM public.periodo_asignatura_registro r WHERE r.periodo_id=$2 AND r.asignatura_id=a.id
  )
 ) SELECT a.id,a.codigo,a.nombre,a.ciclo,a.creditos,a.horas_teoria,a.horas_practica,a.horas_laboratorio,
  p.codigo malla,p.anio,c.codigo escuela
 FROM public.carrera c LEFT JOIN public.plan_estudio p ON p.carrera_id=c.id
 LEFT JOIN fichas a ON a.plan_id=p.id WHERE c.id=$1`,[career,period],tx);
const isCpg2019=(catalog,plan)=>plan==='2019'&&catalog[0]?.escuela==='CPG';
const activeCatalogMatches=(catalog,code,cycle)=>code&&cycle?catalog.filter(row=>
  String(row.codigo??'').trim().toUpperCase()===String(code).trim().toUpperCase()&&Number(row.ciclo)===Number(cycle)):[];
const catalogSubject=(catalog,code,cycle,plan)=>{
 if(!code)return null;
 if(isCpg2019(catalog,plan)){
  if(!cycle)return null;
  const antigua=catalog.filter(row=>wordKey(row.malla)==='antigua'&&
   wordKey(row.codigo)===wordKey(code)&&Number(row.ciclo)===Number(cycle));
  return antigua.length===1?antigua[0]:null;
 }
 const matches=catalog.filter(row=>wordKey(row.codigo)===wordKey(code)&&(!cycle||Number(row.ciclo)===Number(cycle)));
 const exact=matches.filter(row=>!plan||wordKey(row.malla)===wordKey(plan)||String(row.anio)===String(plan));
 if(exact.length)return exact.length===1?exact[0]:null;
 const alias=plan==='2022'?'nueva':null;
 const legacy=matches.filter(row=>row.escuela==='CPG'&&row.anio==null&&wordKey(row.malla)===alias);
 return legacy.length===1?legacy[0]:null;
};
const matchingRooms=(label,rooms)=>label?rooms.filter(room=>roomsMatch(label,room.codigo)||roomsMatch(label,room.nombre)):[];
const updatePhase=(period,phase,tx)=>rows('UPDATE public.periodo_academico SET horario_estado=$2 WHERE id=$1',[idOf(period),phase],tx);
const phaseForSchedule=async(period,tx)=>{
 const counts=await one(`SELECT count(*)::int imports,count(*) FILTER (WHERE NOT confirmado)::int por_revisar,
   (SELECT count(*)::int FROM public.horario_materia m WHERE m.periodo_id=$1 AND m.estado='PENDIENTE' AND ${visibleMatter('m')}) pendientes
   FROM public.horario_importacion WHERE periodo_id=$1`,[idOf(period)],tx);
 return !counts.imports?'BORRADOR':counts.por_revisar?'REVISION':counts.pendientes?'EN_ASIGNACION':'PENDIENTE';
};
const validBlockTime=(day,start,end)=>Number.isInteger(day)&&day>=1&&day<=5&&end>start&&
 [start,end].every(n=>Number.isFinite(n)&&n>=0&&n<=24&&Math.abs(n*60-Math.round(n*60))<1e-7);
const resolveBlock=(original,correction)=>{
 const dia=original.dia??correction?.dia??null;
 const inicio=original.inicio??correction?.inicio??null;
 const fin=original.fin??correction?.fin??null;
 return {...original,dia,inicio,fin,horario_pendiente:!validBlockTime(dia,inicio,fin),
  ambiente_id:correction?.ambiente_id??null};
};
const slotWithoutRoom=slot=>!hasConfirmedRoom(slot);
const roomEditableSlot=slot=>slot.aula_manual||slotWithoutRoom(slot);
const previewFor=async(record,tx)=>{
 const ctx=await context(record.periodo_id,tx),career=record.original.carrera_id;
 const catalog=await wordCatalog(record.periodo_id,career,tx);
 const existingMatters=await rows(`SELECT m.clave,g.ciclo,g.seccion,ARRAY(
   SELECT ai.codigo FROM public.horario_materia_asignatura x
   JOIN public.horario_asignatura_importada ai ON ai.id=x.asignatura_importada_id WHERE x.materia_id=m.id
  ) codigos FROM public.horario_materia m
  JOIN public.horario_importacion i ON i.id=m.importacion_id
  LEFT JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
  WHERE m.periodo_id=$1 AND m.importacion_id<>$2
   AND COALESCE(g.carrera_id,NULLIF(i.original->>'carrera_id','')::bigint)=$3`,[record.periodo_id,record.id,career],tx);
 const existingKeys=new Set(existingMatters.flatMap(({clave,ciclo,seccion,codigos})=>
  ciclo&&codigos.length&&codigos.every(Boolean)?[clave,[ciclo,[...codigos].sort().join('+'),seccion].join('|')]:[clave]));
 const missingElectiveDetails=record.original.unidades.some(unit=>unit.tipo==='CLASE'&&!unit.codigo&&
  unit.asignaturas_posibles==null&&/^electivo\b/.test(wordKey(unit.nombre))&&/^20\d{2}$/.test(unit.malla??''));
 const legacyNative=record.confirmado&&record.original.unidades.some(unit=>unit.tipo==='CLASE'&&/^20\d{2}$/.test(unit.malla??''));
 const parsedOptions=missingElectiveDetails||legacyNative?await parseWordSchedule(record.documento).catch(()=>null):null;
 const optionsByKey=new Map((parsedOptions?.unidades??[]).filter(unit=>unit.asignaturas_posibles?.length)
  .map(unit=>[unit.clave,unit.asignaturas_posibles]));
 const unidades=record.original.unidades.map(unit=>{
  const asignaturas_posibles=unit.asignaturas_posibles??optionsByKey.get(unit.clave);
  const codes=unit.codigos?.length?unit.codigos:[unit.codigo].filter(Boolean);
  const exact=ctx.ofertas.filter(o=>o.carrera_id===career&&codes.includes(o.codigo)&&(!unit.ciclo||o.ciclo===unit.ciclo)&&
   (isCpg2019(catalog,unit.malla)?catalogSubject(catalog,o.codigo,unit.ciclo,unit.malla)?.id===o.asignatura_id:
    !unit.malla||wordKey(o.plan)===wordKey(unit.malla))&&(!sectionKey(unit.seccion)||sectionKey(o.seccion)===sectionKey(unit.seccion)));
  const sameName=exact.filter(o=>wordKey(o.nombre)===wordKey(unit.nombre));
  const teachers=unit.docente_original?ctx.docentes.filter(d=>teacherKey(d.nombre_completo)===teacherKey(unit.docente_original)&&
   (!unit.revisar_docente_word||eligible(d,career))):[];
  const groups=ctx.grupos.filter(g=>g.carrera_id===career&&(!unit.ciclo||g.ciclo===unit.ciclo)&&(!sectionKey(unit.seccion)||sectionKey(g.seccion)===sectionKey(unit.seccion)));
   const blockMappings=unit.bloques.map(block=>{
    const matching=matchingRooms(block.aula_original,ctx.ambientes);
    return {inicio:block.inicio,fin:block.fin,ambiente_id:matching.length===1?matching[0].id:null};
   });
  const automatic={oferta_ids:codes.length>1?[]:sameName.length===1?[sameName[0].id]:exact.length===1?[exact[0].id]:[],grupo_id:groups.length===1?groups[0].id:'',
    ciclo:unit.ciclo??'',seccion:unit.seccion??'',docente_id:unit.docente_original&&teachers.length===1?teachers[0].docente_id:'',
    bloques:blockMappings,modalidad:codes.length>1&&!hasSharedCodes(unit)?'FUSION':'REGULAR'};
  const seleccion={...automatic,...record.resoluciones[unit.clave]};
  const subjectChecks=(unit.asignaturas??[]).map(subject=>{
   if(!hasSharedCodes(unit))return {...subject,asignatura_id:catalogSubject(catalog,subject.codigo,unit.ciclo,unit.malla)?.id??null};
   const matches=activeCatalogMatches(catalog,subject.codigo,seleccion.ciclo||unit.ciclo);
   const match=matches.length===1?matches[0]:null;
   return {...subject,nombre:match?.nombre??subject.nombre,asignatura_id:match?.id??null,
    ...(matches.length!==1&&{revision_catalogo:matches.length?'Varias fichas activas coincidentes.':'Falta una ficha activa en el catálogo.'})};
  });
  return {...unit,asignaturas:subjectChecks,
   ...(unit.revisar_docente_word&&{coincidencias_docente:teachers.length}),
   ...(asignaturas_posibles&&{asignaturas_posibles}),bloques:unit.bloques.map((block,index)=>({
   ...resolveBlock(block,seleccion.bloques?.[index]),
   dia_por_resolver:block.dia==null,hora_por_resolver:block.inicio==null||block.fin==null,
  })),posible_duplicado:existingKeys.has(unit.clave),seleccion,candidatos:exact.map(o=>o.id)};
 });
 if(!record.confirmado&&unidades.some(unit=>unit.revisar_docente_word))await planWordTeachers(record,unidades,ctx,tx);
  const period=await one('SELECT horario_estado,carga_generada_en FROM public.periodo_academico WHERE id=$1',[record.periodo_id],tx);
 const materias=await rows(`SELECT m.*,d.nombre_completo docente,dp.tipo docente_tipo,gi.etiqueta grupo_etiqueta,gi.seccion grupo_seccion,
   gi.ciclo grupo_ciclo,gi.carrera_id,c.nombre carrera_nombre,gi.grupo_academico_id,f.cursos fusion_programada,
   ARRAY(SELECT oferta_id FROM public.horario_materia_oferta x WHERE x.materia_id=m.id ORDER BY oferta_id) oferta_ids,
   COALESCE((SELECT json_agg(json_build_object('id',ai.id,'codigo',COALESCE(r.codigo,ai.codigo),'nombre',COALESCE(r.nombre,ai.nombre),'ciclo',COALESCE(r.ciclo,ai.ciclo),
      'asignatura_id',ai.asignatura_id,'creditos',CASE WHEN r.id IS NULL THEN ai.creditos ELSE r.creditos END,
      'teoria',CASE WHEN r.id IS NULL THEN ai.horas_teoria ELSE r.horas_teoria END,
      'practica',CASE WHEN r.id IS NULL THEN ai.horas_practica ELSE r.horas_practica END,
      'laboratorio',CASE WHEN r.id IS NULL THEN ai.horas_laboratorio ELSE r.horas_laboratorio END) ORDER BY x.orden)
    FROM public.horario_materia_asignatura x JOIN public.horario_asignatura_importada ai ON ai.id=x.asignatura_importada_id
    LEFT JOIN public.asignatura_semestral r ON r.id=ai.asignatura_id AND r.periodo_id=m.periodo_id
    WHERE x.materia_id=m.id),'[]'::json) asignaturas
  FROM public.horario_materia m LEFT JOIN public.docente d ON d.id=m.docente_id
  LEFT JOIN public.docente_periodo dp ON dp.periodo_id=m.periodo_id AND dp.docente_id=m.docente_id
  LEFT JOIN public.horario_grupo_importado gi ON gi.id=m.grupo_importado_id
  LEFT JOIN public.carrera c ON c.id=gi.carrera_id
  LEFT JOIN public.horario_fusion f ON f.materia_principal_id=m.id
  WHERE m.importacion_id=$1 AND ${visibleMatter('m')} ORDER BY m.id`,[record.id],tx);
 const sesiones=await rows(`SELECT s.*,EXTRACT(EPOCH FROM hora_inicio)::float8/3600 inicio,EXTRACT(EPOCH FROM hora_fin)::float8/3600 fin,
   COALESCE(a.codigo,s.aula_referencia,'') aula,s.aula_referencia
  FROM public.sesion_horario s JOIN public.horario_materia m ON m.id=s.materia_importada_id LEFT JOIN public.ambiente a ON a.id=s.ambiente_id WHERE m.importacion_id=$1 AND ${visibleMatter('m')} ORDER BY s.dia,s.hora_inicio`,[record.id],tx);
 const {documento:_document,original:_original,resoluciones:_resolutions,...publicRecord}=record;
 const byCourse=new Map((parsedOptions?.unidades??[]).flatMap(unit=>{
  const entries=unit.docente_desde_ficha?[{codigo:unit.codigo,docente:unit.docente_original}]:unit.asignaturas_posibles??[];
  return entries.filter(entry=>entry.docente).map(entry=>[[unit.ciclo,unit.seccion,entry.codigo].join('|'),entry.docente]);
 }));
 const editableRooms=Map.groupBy(sesiones.filter(roomEditableSlot),slot=>slot.materia_importada_id);
 const confirmedMatters=materias.map(matter=>{
  const details=matter.origen.asignaturas_posibles??optionsByKey.get(matter.clave);
  const word=byCourse.get([matter.grupo_ciclo,matter.grupo_seccion,matter.asignaturas[0]?.codigo].join('|'));
  const slots=matter.origen.aula_por_verificar?editableRooms.get(matter.id)??[]:[];
  const currentRooms=[...new Set(slots.map(slot=>slot.aula_referencia||slot.aula).filter(Boolean))];
  return {...matter,aula_pendiente:slots.some(slotWithoutRoom),aula_editable:slots.length>0,
   aula_actual:currentRooms.length===1?currentRooms[0]:'',
   ...(word&&!matter.origen.docente_original&&{origen:{...matter.origen,docente_original:word,docente_desde_ficha:true}}),
   ...(details?.length&&!matter.asignaturas.some(subject=>subject.codigo)&&{asignaturas_posibles:details})};
 });
  return {...publicRecord,tablas:record.original.tablas,avisos:record.original.avisos,unidades, ...ctx,carrera_id:record.original.carrera_id,materias:confirmedMatters,sesiones,
   horario_estado:period.horario_estado,carga_generada:Boolean(period.carga_generada_en)};
};
const recordOf=async(period,id,tx)=>await one('SELECT * FROM public.horario_importacion WHERE id=$1 AND periodo_id=$2',[idOf(id),idOf(period)],tx)??notFound();
export const previewWord=(period,buffer,name,career)=>atomic(async tx=>{
 await writableImportPeriod(period,tx);
 const c=await one('SELECT id FROM public.carrera WHERE id=$1 AND activa',[idOf(career)],tx);if(!c)invalid('Selecciona una carrera.');
 let parsed;try{parsed=await parseWordSchedule(buffer);}catch(error){invalid(error.message);}
 const previous=await one('SELECT * FROM public.horario_importacion WHERE periodo_id=$1 AND sha256=$2',[period,parsed.sha256],tx);
 const record=previous??await putRow('horario_importacion',{periodo_id:period,nombre_archivo:String(name??'horario.docx').split(/[\\/]/).pop().slice(0,240),sha256:parsed.sha256,
  documento:buffer,original:JSON.stringify({...parsed,carrera_id:c.id})},tx);
 if(!record.confirmado)await updatePhase(period,'REVISION',tx);
 return previewFor(record,tx);
});
export const listImports=period=>rows(`SELECT h.id,h.nombre_archivo,h.confirmado,h.creado,
  NULLIF(h.original->>'carrera_id','')::bigint carrera_id,c.nombre carrera_nombre,c.codigo carrera_codigo
 FROM public.horario_importacion h
 LEFT JOIN public.carrera c ON c.id=NULLIF(h.original->>'carrera_id','')::bigint
 WHERE h.periodo_id=$1 ORDER BY h.id`,[idOf(period)]);
export const readImport=(period,id)=>atomic(async tx=>previewFor(await recordOf(period,id,tx),tx));
export const removeImportRows=async(period,record,tx)=>{
 await rows("SELECT set_config('app.delete_word_import_id',$1,true)",[String(record.id)],tx);
 const state=await one('SELECT horario_estado FROM public.periodo_academico WHERE id=$1 FOR UPDATE',[idOf(period)],tx);
 const generatedAssignments=await rows(`SELECT DISTINCT a.id FROM public.asignacion_carga a
  JOIN public.horario_materia m ON m.asignacion_id=a.id
  WHERE a.periodo_id=$1 AND m.importacion_id=$2 AND a.observaciones='Carga generada desde el horario Word finalizado'
   AND NOT EXISTS (SELECT 1 FROM public.horario_materia other WHERE other.asignacion_id=a.id AND other.importacion_id<>$2)
   AND NOT EXISTS (SELECT 1 FROM public.sesion_horario other WHERE other.asignacion_id=a.id
    AND (other.materia_importada_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.horario_materia owned WHERE owned.id=other.materia_importada_id AND owned.importacion_id=$2)))`,
  [idOf(period),record.id],tx);
 const generatedLoad=await one(`SELECT count(*)::int total FROM public.carga_horario_generada c
  JOIN public.horario_materia m ON m.id=c.materia_importada_id WHERE c.periodo_id=$1 AND m.importacion_id=$2`,[idOf(period),record.id],tx);
 const mustReopen=state?.horario_estado==='FINALIZADO';
 if(mustReopen){
  await rows("UPDATE public.periodo_academico SET horario_estado='REVISION',carga_completa=false,carga_generada_en=NULL WHERE id=$1",[idOf(period)],tx);
 }
 await rows(`UPDATE public.horario_asignatura_importada a SET importacion_id=(
   SELECT m.importacion_id FROM public.horario_materia_asignatura x JOIN public.horario_materia m ON m.id=x.materia_id
   WHERE x.asignatura_importada_id=a.id AND m.importacion_id<>$1 ORDER BY m.importacion_id LIMIT 1)
  WHERE a.importacion_id=$1 AND EXISTS (
   SELECT 1 FROM public.horario_materia_asignatura x JOIN public.horario_materia m ON m.id=x.materia_id
   WHERE x.asignatura_importada_id=a.id AND m.importacion_id<>$1)`,[record.id],tx);
 await rows(`UPDATE public.horario_grupo_importado g SET importacion_id=(
   SELECT m.importacion_id FROM public.horario_materia m WHERE m.grupo_importado_id=g.id AND m.importacion_id<>$1
   ORDER BY m.importacion_id LIMIT 1)
  WHERE g.importacion_id=$1 AND EXISTS (
   SELECT 1 FROM public.horario_materia m WHERE m.grupo_importado_id=g.id AND m.importacion_id<>$1)`,[record.id],tx);
 await rows('DELETE FROM public.sesion_horario WHERE materia_importada_id IN (SELECT id FROM public.horario_materia WHERE importacion_id=$1)',[record.id],tx);
 await rows('DELETE FROM public.carga_horario_generada WHERE materia_importada_id IN (SELECT id FROM public.horario_materia WHERE importacion_id=$1)',[record.id],tx);
 await rows('DELETE FROM public.horario_materia_oferta WHERE materia_id IN (SELECT id FROM public.horario_materia WHERE importacion_id=$1)',[record.id],tx);
 await rows('DELETE FROM public.horario_materia WHERE importacion_id=$1',[record.id],tx);
 await rows(`DELETE FROM public.horario_asignatura_importada a WHERE a.importacion_id=$1
  AND NOT EXISTS (SELECT 1 FROM public.horario_materia_asignatura x WHERE x.asignatura_importada_id=a.id)`,[record.id],tx);
 await rows(`DELETE FROM public.horario_grupo_importado g WHERE g.importacion_id=$1
  AND NOT EXISTS (SELECT 1 FROM public.horario_materia m WHERE m.grupo_importado_id=g.id)`,[record.id],tx);
 if(generatedAssignments.length)await rows('DELETE FROM public.asignacion_carga WHERE id=ANY($1::bigint[])',
  [generatedAssignments.map(item=>String(item.id))],tx);
 await rows('DELETE FROM public.horario_importacion WHERE id=$1',[record.id],tx);
 if(mustReopen||Number(generatedLoad?.total)>0||generatedAssignments.length)
  await rows('UPDATE public.periodo_academico SET carga_completa=false,carga_generada_en=NULL WHERE id=$1',[idOf(period)],tx);
 await updatePhase(period,await phaseForSchedule(period,tx),tx);
};
export const deleteImport=(period,id,options={})=>atomic(async tx=>{
 const p=await periodOf(period,tx),record=await recordOf(p.id,id,tx);
 if(p.horario_estado==='FINALIZADO'&&options.confirmar_finalizado!==true)
  conflict('El horario está finalizado. Confirma explícitamente que quieres reabrirlo y eliminar esta importación.');
 await removeImportRows(p.id,record,tx);
 return {eliminada:true,reabierto:p.horario_estado==='FINALIZADO'};
});
export const saveResolutions=(period,id,body)=>atomic(async tx=>{
 await writableImportPeriod(period,tx);const record=await recordOf(period,id,tx);if(record.confirmado)conflict('La importación ya está confirmada. Sus bloques están protegidos.');
 const validKeys=new Set(record.original.unidades.map(u=>u.clave));
 const fields=['oferta_ids','grupo_id','docente_id','docente_confirmado','modalidad','fusion_id','horas_dirigido','bloques','ciclo','seccion','nombres','grupo_compartido_verificado'];
 if(!body?.resoluciones||typeof body.resoluciones!=='object'||Array.isArray(body.resoluciones))invalid('Indica las correcciones de la previsualización.');
 const resolutions={...record.resoluciones};
 const ctx=await context(period,tx);
 for(const [key,value]of Object.entries(body.resoluciones)){
  if(!validKeys.has(key)||!value||typeof value!=='object'||Object.keys(value).some(f=>!fields.includes(f)))invalid('Corrección de importación inválida.');
  const unit=record.original.unidades.find(u=>u.clave===key);
  if(unit.tipo==='REFERENCIA_AULA')invalid('La referencia de aula se conserva tal como figura en el Word.');
  if(value.ciclo!=null&&value.ciclo!==''){
   const cycle=Number(value.ciclo);
   if(!Number.isInteger(cycle)||cycle<1||cycle>10)invalid('Selecciona un ciclo curricular entre I y X.');
   if(unit.ciclo!=null&&cycle!==Number(unit.ciclo))invalid('El ciclo identificado en el Word no se puede cambiar.');
  }
  if(value.seccion!=null&&String(value.seccion)!==String(unit.seccion??'')){
   if(unit.seccion)invalid('El grupo identificado en el Word no se puede cambiar.');
   if(!['','A','B'].includes(String(value.seccion).toUpperCase()))invalid('Selecciona un grupo A, B o único.');
  }
  if(value.nombres!=null){
   const codes=new Set(unit.codigos??[]);
   if(!value.nombres||typeof value.nombres!=='object'||Array.isArray(value.nombres)||Object.keys(value.nombres).some(code=>!codes.has(code))||
    Object.values(value.nombres).some(name=>typeof name!=='string'||!name.trim()||name.trim().length>250))
    invalid('Revisa los nombres de las asignaturas identificadas en el Word.');
  }
  if(value.oferta_ids!=null){
   const selected=Array.isArray(value.oferta_ids)?value.oferta_ids.map(id=>String(idOf(id))):[];
   if(selected.some(id=>!ctx.ofertas.some(o=>String(o.id)===id)))invalid('La referencia opcional al catálogo no existe en este semestre.');
  }
  if(value.docente_id&&!unit.docente_original&&!unit.revisar_docente_word)invalid('Los docentes de cursos pendientes se asignan después de confirmar la importación.');
  if(value.docente_id&&(unit.docente_original||unit.revisar_docente_word)){
   const teacher=ctx.docentes.find(d=>d.docente_id===idOf(value.docente_id));
   if(!teacher)invalid('Selecciona un docente registrado para vincular el nombre del Word.');
   if(unit.revisar_docente_word&&!eligible(teacher,record.original.carrera_id))invalid('Docente no disponible para esta carrera y semestre.');
   if(unit.docente_original&&teacherKey(teacher.nombre_completo)!==teacherKey(unit.docente_original)&&value.docente_confirmado!==true)
    invalid('Confirma que el docente elegido corresponde al nombre escrito en el Word.');
  }
  if(value.bloques!=null){
   if(!Array.isArray(value.bloques)||value.bloques.length!==unit.bloques.length)invalid('Los bloques importados no se pueden agregar ni retirar.');
   value.bloques.forEach((block,index)=>{
    const original=unit.bloques[index];
    if(!block||Object.keys(block).some(k=>!['dia','inicio','fin','ambiente_id'].includes(k))||
      original.dia!=null&&block.dia!=null&&block.dia!==original.dia||
      original.inicio!=null&&block.inicio!==original.inicio||original.fin!=null&&block.fin!==original.fin)
     invalid('No se pueden cambiar los días ni las horas identificados en el Word.');
    if(resolveBlock(original,block).horario_pendiente)
     invalid('Indica el día y un intervalo válido para '+(unit.codigo||unit.nombre)+'.');
    const room=block.ambiente_id&&ctx.ambientes.find(a=>a.id===idOf(block.ambiente_id));
    if(block.ambiente_id&&(!room||!original.aula_original||!roomsMatch(original.aula_original,room.codigo)&&!roomsMatch(original.aula_original,room.nombre)))
     invalid('El aula debe coincidir con la referencia del Word.');
   });
  }
  resolutions[key]=value;
 }
 await rows('UPDATE public.horario_importacion SET resoluciones=$2 WHERE id=$1',[record.id,JSON.stringify(resolutions)],tx);
 await updatePhase(period,'REVISION',tx);
 return previewFor({...record,resoluciones:resolutions},tx);
});
const eligible=(teacher,career)=>teacher&&teacher.activo&&!teacher.suspendido&&teacher.situacion==='DOCENCIA'&&teacher.tipo!=='JP'
 &&(teacher.tipo!=='EXTERNO'||externalTeacherCanTeach(teacher,career));
const blocksFor=(unit,selection)=>unit.bloques.map((original,index)=>{
 const block=resolveBlock(original,selection.bloques?.[index]);
 if(block.horario_pendiente)invalid((unit.codigo||unit.nombre)+' (ciclo '+(selection.ciclo||unit.ciclo_referencia||'?')+
  ', día '+(block.dia??'sin identificar')+'): '+(original.duda_horario||'Revisa el intervalo horario en la vista previa.'));
 return {...block,ambiente_id:block.ambiente_id?String(idOf(block.ambiente_id)):null};
});
const resolvedCycle=(unit,selection)=>{
 const value=selection.ciclo==null||selection.ciclo===''?unit.ciclo:Number(selection.ciclo);
 if(!Number.isInteger(Number(value))||Number(value)<1||Number(value)>10)
  invalid('Completa el ciclo curricular de '+(unit.codigo||unit.nombre)+' antes de importar.');
 if(unit.ciclo!=null&&Number(value)!==Number(unit.ciclo))invalid('No se puede cambiar el ciclo identificado en el Word.');
 return Number(value);
};
const importedGroup=async({record,career,cycle,section,malla,catalogGroup},tx)=>{
 const label=section||'Único';
 let group=await one(`SELECT * FROM public.horario_grupo_importado
  WHERE periodo_id=$1 AND carrera_id=$2 AND COALESCE(ciclo,0)=COALESCE($3,0)
    AND lower(btrim(COALESCE(malla_referencia,'')))=lower(btrim(COALESCE($4,'')))
    AND lower(btrim(etiqueta))=lower(btrim($5)) FOR UPDATE`,
  [record.periodo_id,career,cycle,malla,label],tx);
 if(!group)group=await putRow('horario_grupo_importado',{periodo_id:record.periodo_id,importacion_id:record.id,
  carrera_id:career,grupo_academico_id:catalogGroup?.id??null,ciclo:cycle,malla_referencia:malla||null,
  seccion:section||'',etiqueta:label},tx);
 else if(!group.grupo_academico_id&&catalogGroup)group=await putRow('horario_grupo_importado',
  {grupo_academico_id:catalogGroup.id},tx,group.id);
 return group;
};
const importedSubject=async({record,career,code,name,cycle,malla,offer,source,catalog,sharedCodes},tx)=>{
 const normalizedCode=String(code??'').trim()||null,normalizedName=String(name??'').replace(/\s+/g,' ').trim();
 if(!normalizedName)invalid('Completa el nombre del curso '+(normalizedCode||'sin código')+' antes de importar.');
 let subject=await one(`SELECT * FROM public.horario_asignatura_importada
  WHERE periodo_id=$1 AND carrera_id=$2 AND COALESCE(ciclo,0)=COALESCE($3,0)
    AND lower(btrim(COALESCE(malla_referencia,'')))=lower(btrim(COALESCE($4,'')))
    AND ((codigo IS NOT NULL AND upper(btrim(codigo))=upper(btrim($5)))
      OR (NOT $7::boolean AND (codigo IS NULL OR btrim(codigo)='') AND lower(btrim(nombre))=lower(btrim($6)))) FOR UPDATE`,
  [record.periodo_id,career,cycle,malla,normalizedCode,normalizedName,Boolean(sharedCodes)],tx);
 const candidates=sharedCodes?activeCatalogMatches(catalog,normalizedCode,cycle):null;
 const match=candidates?candidates.length===1?candidates[0]:null:catalogSubject(catalog,normalizedCode,cycle,malla);
 const reference=offer?.asignatura_id&&!isCpg2019(catalog,malla)?offer.asignatura_id:match?.id;
 if(reference)await registerSemesterCourse(record.periodo_id,reference,tx);
 if(subject){
  if(!sharedCodes&&wordKey(subject.nombre)!==wordKey(normalizedName))conflict(`${normalizedCode||normalizedName} ya existe en este semestre con otro nombre. Revisa la diferencia antes de volver a importar.`);
  if((sharedCodes||isCpg2019(catalog,malla))&&subject.asignatura_id!==(match?.id??null))
   return putRow('horario_asignatura_importada',{asignatura_id:match?.id??null},tx,subject.id);
  if(!subject.asignatura_id&&match)return putRow('horario_asignatura_importada',{asignatura_id:match.id},tx,subject.id);
  return subject;
 }
 const catalogRow=!isCpg2019(catalog,malla)&&offer?.asignatura_id?await one(`SELECT a.id,a.creditos,a.horas_teoria,a.horas_practica,a.horas_laboratorio
  FROM public.asignatura_semestral a WHERE a.id=$1 AND a.periodo_id=$2`,[offer.asignatura_id,record.periodo_id],tx)
  :match;
 return putRow('horario_asignatura_importada',{periodo_id:record.periodo_id,importacion_id:record.id,
  carrera_id:career,asignatura_id:catalogRow?.id??null,codigo:normalizedCode,nombre:normalizedName,ciclo:cycle,
  malla_referencia:malla||null,creditos:source?.creditos??catalogRow?.creditos??null,horas_teoria:source?.teoria??catalogRow?.horas_teoria??null,
  horas_practica:source?.practica??catalogRow?.horas_practica??null,horas_laboratorio:catalogRow?.horas_laboratorio??null},tx);
};

const sourceCoordinates=unit=>JSON.stringify((unit.bloques??[])
 .map(({tabla,fila,columna})=>[tabla,fila,columna]).sort());
const sharedSourceMatches=(stored,source)=>stored.tipo==='CLASE'&&
 sectionKey(stored.seccion)===sectionKey(source.seccion)&&
 Number(stored.ciclo??stored.ciclo_referencia)===Number(source.ciclo??source.ciclo_referencia)&&
 stored.bloques?.length>0&&stored.bloques.every(b=>[b.tabla,b.fila,b.columna].every(Number.isInteger))&&
 sourceCoordinates(stored)===sourceCoordinates(source);

export const repairSharedWordCourses=(importId,{apply=false}={})=>atomic(async tx=>{
 const record=await one('SELECT * FROM public.horario_importacion WHERE id=$1 FOR UPDATE',[idOf(importId)],tx);
 if(!record)notFound();
 const parsed=await parseWordSchedule(record.documento);
 if(parsed.sha256!==record.sha256)conflict('El documento archivado no coincide con la huella de la importación.');
 const career=record.original.carrera_id,catalog=await wordCatalog(record.periodo_id,career,tx);
 const changes=[],unidades=[...record.original.unidades];
 for(const source of parsed.unidades.filter(unit=>unit.codigos_compartidos)){
  const matching=unidades.filter(unit=>sharedSourceMatches(unit,source));
  if(matching.length!==1){
   changes.push({curso:source.nombre,codigos:source.codigos,revision:'No se identificó un único registro guardado para los bloques del Word.'});
   continue;
  }
  const old=matching[0],unit={...old,codigo:source.codigo,codigos:source.codigos,codigos_compartidos:true,asignaturas:source.asignaturas};
  delete unit.electivo_compartido;
  const matter=record.confirmado?await one(`SELECT m.*,g.ciclo,g.malla_referencia
   FROM public.horario_materia m JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
   WHERE m.importacion_id=$1 AND m.clave=$2 AND m.tipo='CLASE'`,[record.id,old.clave],tx):null;
  if(record.confirmado&&!matter){
   changes.push({curso:old.nombre,codigos:source.codigos,revision:'Falta identificar la asignatura confirmada.'});
   continue;
  }
  const cycle=matter?.ciclo??record.resoluciones[old.clave]?.ciclo??old.ciclo;
  const checks=source.codigos.map(codigo=>({codigo,total:activeCatalogMatches(catalog,codigo,cycle).length}));
  const links=matter?await rows(`SELECT a.codigo,a.asignatura_id FROM public.horario_materia_asignatura x
   JOIN public.horario_asignatura_importada a ON a.id=x.asignatura_importada_id
   WHERE x.materia_id=$1 ORDER BY x.orden`,[matter.id],tx):[];
  const metadataCurrent=old.codigos_compartidos&&(!matter||matter.origen.codigos_compartidos);
  const linksCurrent=!matter||links.length===checks.length&&checks.every(({codigo,total},index)=>
   links[index].codigo===codigo&&(total!==1?links[index].asignatura_id==null:
    links[index].asignatura_id===activeCatalogMatches(catalog,codigo,cycle)[0].id));
  const needsUpdate=!metadataCurrent||!linksCurrent;
  changes.push({curso:old.nombre,materia_id:matter?.id,ciclo:cycle,codigos:checks,actualizar:needsUpdate});
  if(!apply||!needsUpdate)continue;
  unidades[unidades.indexOf(old)]=unit;
  if(!matter)continue;
  const subjects=[];
  for(const item of source.asignaturas){
   const name=activeCatalogMatches(catalog,item.codigo,cycle);
   subjects.push(await importedSubject({record,career,code:item.codigo,name:name.length===1?name[0].nombre:item.nombre,
    cycle,malla:matter.malla_referencia,source:item,catalog,sharedCodes:true},tx));
  }
  if(!linksCurrent){
   await rows('DELETE FROM public.horario_materia_asignatura WHERE materia_id=$1',[matter.id],tx);
   for(const [index,subject] of subjects.entries())
    await rows(`INSERT INTO public.horario_materia_asignatura(materia_id,periodo_id,asignatura_importada_id,orden)
     VALUES($1,$2,$3,$4)`,[matter.id,record.periodo_id,subject.id,index+1],tx);
  }
  if(!matter.origen.codigos_compartidos){
   const origen={...matter.origen,codigo:unit.codigo,codigos:unit.codigos,codigos_compartidos:true,asignaturas:unit.asignaturas};
   delete origen.electivo_compartido;
   await rows('ALTER TABLE public.horario_materia DISABLE TRIGGER horario_materia_protegida',[],tx);
   await putRow('horario_materia',{origen:JSON.stringify(origen)},tx,matter.id);
   await rows('ALTER TABLE public.horario_materia ENABLE TRIGGER horario_materia_protegida',[],tx);
  }
 }
 if(apply&&unidades.some((unit,index)=>unit!==record.original.unidades[index])){
  await rows('ALTER TABLE public.horario_importacion DISABLE TRIGGER importacion_horario_protegida',[],tx);
  await putRow('horario_importacion',{original:JSON.stringify({...record.original,unidades})},tx,record.id);
  await rows('ALTER TABLE public.horario_importacion ENABLE TRIGGER importacion_horario_protegida',[],tx);
 }
 return {importacion_id:record.id,periodo_id:record.periodo_id,escuela_id:career,cambios:changes};
});

export const confirmImport=(period,id)=>atomic(async tx=>{
 const term=await writableImportPeriod(period,tx);const record=await recordOf(period,id,tx);if(record.confirmado)return previewFor(record,tx);
 const preview=await previewFor(record,tx),prepared=new Map(),catalog=await wordCatalog(period,record.original.carrera_id,tx);
 const combinations=await permittedFusionsForPeriod(term,tx);
 const activeFusions=await rows('SELECT grupo,cursos FROM public.horario_fusion WHERE periodo_id=$1 AND carrera_id=$2',[period,record.original.carrera_id],tx);
  for(const unit of preview.unidades){
   if(unit.tipo==='REFERENCIA_AULA')continue;
   if(unit.posible_duplicado)
    conflict('La asignatura y el grupo ya están registrados en este período para esta escuela. Revisa la importación duplicada.');
   const s=unit.seleccion,cycle=unit.tipo==='TUTORIA'?(Number(s.ciclo||unit.ciclo)||null):resolvedCycle(unit,s);
   if(unit.grupo_fuente&&s.grupo_compartido_verificado!==true)
    invalid('Revisa '+unit.codigo+' y confirma si los grupos A y B comparten la sesión antes de importar.');
   const section=String(s.seccion??unit.seccion??'').trim().toUpperCase();
   if(!['','A','B'].includes(section))invalid('El grupo debe ser A, B o único.');
   const offerIds=hasSharedCodes(unit)?[]:[...new Set((s.oferta_ids??[]).filter(Boolean).map(idOf))].sort();
   const offers=preview.ofertas.filter(o=>offerIds.includes(String(o.id)));
   if(offers.length!==offerIds.length)invalid('La referencia opcional al catálogo no existe en este semestre.');
   if(offers.some(o=>o.carrera_id!==record.original.carrera_id))invalid('La referencia al catálogo debe pertenecer a la carrera importada.');
   const codes=unit.codigos?.length?unit.codigos:[unit.codigo].filter(Boolean);
   const occupied=activeFusions.find(fusion=>sectionKey(fusion.grupo)===sectionKey(section)&&
    fusion.cursos.some(course=>codes.some(code=>String(code).trim().toUpperCase()===course.codigo)));
   if(occupied)conflict(unit.codigo+': el curso y grupo ya pertenecen a una fusión de este semestre.');
   if(offers.some(o=>cycle&&Number(o.ciclo)!==cycle))invalid(unit.codigo+': el ciclo de la referencia del catálogo no coincide con el Word.');
   if(offers.some(o=>section&&sectionKey(o.seccion)!==sectionKey(section)))invalid(unit.codigo+': el grupo de la referencia del catálogo no coincide con el Word.');
   if(offers.some(o=>isCpg2019(catalog,unit.malla)?catalogSubject(catalog,o.codigo,cycle,unit.malla)?.id!==o.asignatura_id:
    unit.malla&&wordKey(o.plan)!==wordKey(unit.malla)))invalid(unit.codigo+': la malla de la referencia del catálogo no coincide con el Word.');
   const groups=preview.grupos.filter(g=>g.carrera_id===record.original.carrera_id&&Number(g.ciclo)===cycle&&
    sectionKey(g.seccion)===sectionKey(section)&&(!unit.malla||wordKey(g.malla)===wordKey(unit.malla)));
   let catalogGroup=null;
   if(s.grupo_id){catalogGroup=preview.grupos.find(g=>String(g.id)===String(idOf(s.grupo_id)));
    if(!catalogGroup||catalogGroup.carrera_id!==record.original.carrera_id||Number(catalogGroup.ciclo)!==cycle||sectionKey(catalogGroup.seccion)!==sectionKey(section))
     invalid('El grupo vinculado al catálogo no coincide con el Word.');}
   else if(groups.length===1)catalogGroup=groups[0];
   const group=await importedGroup({record,career:record.original.carrera_id,cycle,section,malla:unit.malla,catalogGroup},tx);
  const teacherId=unit.revisar_docente_word?unit.revision_docente?.docente_id:s.docente_id;
  const teacher=teacherId?preview.docentes.find(d=>String(d.docente_id)===String(teacherId)):null;
  if(!unit.revisar_docente_word&&unit.docente_original&&
   (!teacher||(teacherKey(teacher.nombre_completo)!==teacherKey(unit.docente_original)&&s.docente_confirmado!==true)))
   invalid('Vincula al docente escrito en el Word con su ficha registrada: '+unit.docente_original);
  if(!unit.revisar_docente_word&&!unit.docente_original&&teacher)invalid('Asigna los docentes pendientes después de confirmar la importación.');
  if(unit.tipo==='TUTORIA'&&teacher)invalid('La tutoría no lleva docente.');
   const modalidad=hasSharedCodes(unit)?'REGULAR':s.modalidad??(codes.length>1?'FUSION':'REGULAR');
  if(!['REGULAR','FUSION','DIRIGIDO'].includes(modalidad))invalid('Modalidad inválida.');
   if(!hasSharedCodes(unit)&&codes.length>1&&modalidad!=='FUSION')
    invalid(unit.codigo+': revisa los códigos distintos del bloque antes de confirmar.');
   if(modalidad==='FUSION'&&!matchesPermittedFusion(codes.map(codigo=>({codigo,carrera:catalog[0]?.escuela})),combinations))
    invalid(unit.codigo+': la combinación no figura en el cuadro de equivalencias de esta escuela.');
   if(s.fusion_id&&!hasSharedCodes(unit)){
    const fusion=preview.fusiones.find(item=>item.id===idOf(s.fusion_id)&&item.habilitada);
    if(modalidad!=='FUSION'||!fusion||fusion.cursos.length!==codes.length||!fusion.cursos.every(course=>
     course.carrera===catalog[0]?.escuela&&codes.includes(course.codigo)))
     invalid('La fusión seleccionada no corresponde a los códigos importados.');
   }
   const items=unit.tipo==='TUTORIA'?[]:(unit.asignaturas?.length?unit.asignaturas:codes.length?codes.map(code=>({codigo:code,nombre:code===unit.codigo?unit.nombre:''})):[{codigo:'',nombre:unit.nombre}]);
   const linkedSubjects=[];
   for(const [index,item]of items.entries()){
    const itemCode=item.codigo??item.code??'';
    const itemName=s.nombres?.[itemCode]||item.nombre||(items.length===1?unit.nombre:'');
    const offer=offers.find(o=>o.codigo===itemCode&&o.carrera_id===record.original.carrera_id&&(!cycle||Number(o.ciclo)===cycle));
    linkedSubjects.push(await importedSubject({record,career:record.original.carrera_id,code:itemCode,name:itemName,
     cycle,malla:unit.malla,offer,source:item,catalog,sharedCodes:hasSharedCodes(unit)},tx));
    if(index>0&&linkedSubjects[index].id===linkedSubjects[index-1].id)invalid('Una asignatura aparece repetida en el mismo bloque.');
   }
   const identity=unit.tipo==='TUTORIA'?'TUTORIA|'+group.id:unit.clave;
   const item=prepared.get(identity)??{unit,selection:s,offers,subjects:linkedSubjects,group,teacher,blocks:[],fixed:Boolean(unit.docente_original&&!unit.revisar_docente_word),cycle,section};
  if(item.teacher&&teacher&&item.teacher.docente_id!==teacher.docente_id)invalid('La misma asignatura y grupo tiene docentes distintos.');
  if(teacher)item.teacher=teacher;
  const blocks=blocksFor(unit,s);
   for(const block of blocks){
   const room=block.ambiente_id&&preview.ambientes.find(a=>a.id===block.ambiente_id);
   if(unit.tipo==='TUTORIA'&&room)invalid('La tutoría no lleva aula.');
   if(unit.tipo==='CLASE'&&room&&(!room.activo||(room.carrera_id&&room.carrera_id!==record.original.carrera_id)||
    !roomsMatch(block.aula_original,room.codigo)&&!roomsMatch(block.aula_original,room.nombre)))invalid('El aula elegida debe coincidir con el Word.');
   if(unit.tipo==='CLASE'&&!block.aula_original&&room)invalid('No agregues un aula que no aparece en el Word.');
  }
  item.blocks.push(...blocks.map(b=>({...b,ambiente_id:unit.tipo==='TUTORIA'?null:b.ambiente_id})));
  prepared.set(identity,item);
 }
 for(const item of prepared.values()){
   const {unit,selection:s,offers,subjects,group,teacher}=item;
  const estado=unit.tipo==='TUTORIA'?'BLOQUEADO':item.fixed?'FIJO':teacher?'ASIGNADO':'PENDIENTE';
   const horasAcademicas=Number(item.blocks.reduce((sum,b)=>sum+Number(b.fin)-Number(b.inicio),0).toFixed(2));
   if(unit.tipo==='CLASE'&&horasAcademicas<=0)invalid('El curso no tiene horas semanales identificables en el Word.');
  const materia=await putRow('horario_materia',{importacion_id:record.id,periodo_id:period,clave:unit.clave,tipo:unit.tipo,estado,docente_id:teacher?.docente_id??null,
    grupo_id:null,grupo_importado_id:group.id,horas_academicas:horasAcademicas||null,
    ...(teacher&&unit.revisar_docente_word&&{disponibilidad_verificada_en:new Date()}),
    modalidad:hasSharedCodes(unit)?'REGULAR':s.modalidad??(subjects.length>1?'FUSION':'REGULAR'),
    fusion_id:hasSharedCodes(unit)?null:s.fusion_id||null,
    origen:JSON.stringify({...unit,ciclo_resuelto:item.cycle,grupo_resuelto:item.section,horas_dirigido:s.horas_dirigido})},tx);
   for(const [index,subject]of subjects.entries())await rows('INSERT INTO public.horario_materia_asignatura(materia_id,periodo_id,asignatura_importada_id,orden) VALUES($1,$2,$3,$4)',
    [materia.id,period,subject.id,index+1],tx);
  for(const offer of offers)await rows('INSERT INTO public.horario_materia_oferta(materia_id,periodo_id,oferta_id) VALUES($1,$2,$3)',[materia.id,period,offer.id],tx);
  const unique=[...new Map(item.blocks.map(b=>[[b.dia,b.inicio,b.fin,b.ambiente_id].join('|'),b])).values()];
  for(const b of unique){
    await putRow('sesion_horario',{periodo_id:period,tipo:unit.tipo,materia_importada_id:materia.id,
     grupo_tutoria_id:unit.tipo==='TUTORIA'?group.grupo_academico_id:null,
     docente_id:teacher?.docente_id??null,ambiente_id:b.ambiente_id||null,aula_referencia:b.aula_original||null,
     dia:b.dia,hora_inicio:clock(b.inicio),hora_fin:clock(b.fin),excepcion:'Horario original importado de Word',excepcion_duracion:true},tx);
  }
 }
 await rows('UPDATE public.horario_importacion SET confirmado=true WHERE id=$1',[record.id],tx);
  await updatePhase(period,await phaseForSchedule(period,tx),tx);
 return previewFor({...record,confirmado:true},tx);
});

const materiaOf=async(period,id,tx)=>await one(`SELECT m.* FROM public.horario_materia m WHERE id=$1 AND periodo_id=$2 AND ${visibleMatter('m')}`,[idOf(id),idOf(period)],tx)??notFound();
const scheduleSlots=(period,tx)=>rows(`SELECT s.id,s.periodo_id,s.materia_importada_id,s.docente_id,s.ambiente_id,s.aula_manual,s.dia,
  EXTRACT(EPOCH FROM s.hora_inicio)::float8/3600 inicio,EXTRACT(EPOCH FROM s.hora_fin)::float8/3600 fin,
  COALESCE(NULLIF(m.origen->>'codigo',''),(SELECT string_agg(ai.codigo,' / ' ORDER BY x.orden)
    FROM public.horario_materia_asignatura x JOIN public.horario_asignatura_importada ai ON ai.id=x.asignatura_importada_id
    WHERE x.materia_id=m.id),(SELECT string_agg(a.codigo,' / ' ORDER BY a.codigo)
    FROM public.asignacion_oferta x JOIN public.oferta_curso o ON o.id=x.oferta_id
    JOIN public.asignatura_semestral a ON a.id=o.asignatura_id AND a.periodo_id=o.periodo_id WHERE x.asignacion_id=ac.id),m.origen->>'nombre','Sesión') codigo,
  COALESCE(d.nombre_completo,'') docente_nombre,COALESCE(r.codigo,'') aula_nombre,s.aula_referencia,
  COALESCE(m.tipo,s.tipo) materia_tipo,m.origen->>'nombre' materia_nombre,gi.carrera_id,c.nombre carrera_nombre,
  (aut.sesion_id IS NOT NULL) aula_autorizada,
  ARRAY(SELECT docente_id FROM public.ocupacion_docente x WHERE x.sesion_id=s.id
    UNION SELECT s.docente_id WHERE s.docente_id IS NOT NULL
    UNION SELECT ac.docente_id WHERE ac.docente_id IS NOT NULL ORDER BY 1) docentes,
  ARRAY(SELECT grupo_id::text FROM public.ocupacion_grupo x WHERE x.sesion_id=s.id
    UNION SELECT s.grupo_tutoria_id::text WHERE s.grupo_tutoria_id IS NOT NULL
    UNION SELECT m.grupo_id::text WHERE m.grupo_id IS NOT NULL
    UNION SELECT gi.grupo_academico_id::text WHERE gi.grupo_academico_id IS NOT NULL
    UNION SELECT ('I:'||m.grupo_importado_id::text) WHERE m.grupo_importado_id IS NOT NULL
    UNION SELECT o.grupo_id::text FROM public.horario_materia_oferta x JOIN public.oferta_curso o ON o.id=x.oferta_id WHERE x.materia_id=m.id ORDER BY 1) grupos
 FROM public.sesion_horario s
 LEFT JOIN public.horario_materia m ON m.id=s.materia_importada_id
 LEFT JOIN public.horario_grupo_importado gi ON gi.id=m.grupo_importado_id
 LEFT JOIN public.carrera c ON c.id=gi.carrera_id
 LEFT JOIN public.horario_cruce_aula_autorizado aut
  ON aut.sesion_id=s.id AND aut.periodo_id=s.periodo_id AND aut.carrera_id=gi.carrera_id
 LEFT JOIN public.asignacion_carga ac ON ac.id=s.asignacion_id
 LEFT JOIN public.docente d ON d.id=COALESCE(s.docente_id,ac.docente_id)
 LEFT JOIN public.ambiente r ON r.id=s.ambiente_id
 WHERE s.periodo_id=$1 AND ${visibleMatter('m')} ORDER BY s.dia,s.hora_inicio,s.id`,[idOf(period)],tx);
// Prior catalog assignments count once, even when a Word matter already represents them.
const priorContractedHours=async(period,tx)=>{
 const prior=await rows(`SELECT a.docente_id,SUM(a.horas_semanales)::float8 horas
  FROM public.asignacion_carga a JOIN public.docente_periodo d ON d.id=a.docente_periodo_id
  WHERE a.periodo_id=$1 AND a.rol='DOCENTE' AND a.modalidad<>'ACTIVIDAD_JP' AND d.tipo='CONTRATADO'
    AND NOT EXISTS(SELECT 1 FROM public.horario_materia m WHERE m.asignacion_id=a.id)
    AND NOT EXISTS(SELECT 1 FROM public.asignacion_oferta ao
      JOIN public.horario_materia_oferta mo ON mo.oferta_id=ao.oferta_id
      WHERE ao.asignacion_id=a.id)
  GROUP BY a.docente_id`,[idOf(period)],tx);
 return new Map(prior.map(item=>[item.docente_id,item.horas]));
};
const otherContractedHours=async(period,tx,directed)=>{
 const prior=await priorContractedHours(period,tx);
 const matters=await rows(`SELECT docente_id,SUM(horas_academicas)::float8 horas
  FROM public.horario_materia m WHERE periodo_id=$1 AND tipo='CLASE' AND docente_id IS NOT NULL AND ${visibleMatter('m')}
  GROUP BY docente_id`,[idOf(period)],tx);
 for(const item of [...matters,...(directed??await listDirectedCourses(period,tx))])
  prior.set(item.docente_id,(prior.get(item.docente_id)??0)+Number(item.horas));
 return prior;
};
const candidateStatus=async(period,materia,teacher,sessions,contractHours,tx)=>{
 const own=sessions.filter(s=>String(s.materia_importada_id)===String(materia.id));
 const ownIds=new Set(own.map(s=>String(s.id)));
 const collisions=sessions.filter(s=>!ownIds.has(String(s.id))&&(s.docentes??[]).map(String).includes(String(teacher.docente_id))&&
  own.some(block=>overlaps(block,s)));
 const incoming=Number(materia.horas_academicas ?? own.reduce((sum,s)=>sum+Number(s.fin)-Number(s.inicio),0));
 const assigned=(contractHours.get(teacher.docente_id)??0)
  -(String(materia.docente_id)===String(teacher.docente_id)?Number(materia.horas_academicas??0):0);
 const contract=contractedLoad(teacher,assigned,incoming);
 const hours=sessions.filter(s=>!ownIds.has(String(s.id))&&(s.docentes??[]).map(String).includes(String(teacher.docente_id)))
  .reduce((sum,s)=>sum+Number(s.fin)-Number(s.inicio),0);
 const unscheduled=contract?null:await one(`SELECT (COALESCE(sum(a.horas_semanales),0)
  +COALESCE((SELECT sum(cd.horas) FROM public.curso_dirigido cd
    JOIN public.docente_periodo dp ON dp.id=cd.docente_periodo_id WHERE cd.periodo_id=$1 AND dp.docente_id=$2),0))::float8 horas
  FROM public.asignacion_carga a
  WHERE a.periodo_id=$1 AND a.docente_id=$2 AND a.modalidad<>'ACTIVIDAD_JP'
    AND NOT EXISTS(SELECT 1 FROM public.sesion_horario s WHERE s.asignacion_id=a.id)
    AND NOT EXISTS(SELECT 1 FROM public.horario_materia m WHERE m.asignacion_id=a.id)`,[idOf(period),teacher.docente_id],tx);
 const ownHours=own.reduce((sum,s)=>sum+Number(s.fin)-Number(s.inicio),0);
 const totalHours=contract?assigned+incoming:hours+ownHours+Number(unscheduled?.horas??0);
 const loadOk=contract?.admite_asignacion??(teacher.jornada==null||totalHours<=Number(teacher.jornada));
 const loadMessage=contract
  ? `Superaría el máximo contratado de ${contract.maximo} h. Quedan ${contract.horas_disponibles} h disponibles para este curso.`
  : 'Superaría sus horas semanales.';
 const conflictIds=collisions.map(s=>String(s.id));
 return {disponible:collisions.length===0&&loadOk,horas:totalHours,conflictos:conflictIds,
  aviso_carga:loadOk?null:loadMessage,
  ...(contract&&{...contract,horas_asignadas:assigned,horas_curso:incoming}),
  motivos:[
   collisions.length?'Tiene cruces con '+collisions.map(s=>s.codigo+' '+clock(s.inicio)+'–'+clock(s.fin)).join(', '):'',!loadOk?loadMessage:''].filter(Boolean)};
};
const planWordTeachers=async(record,units,ctx,tx)=>{
 const period=record.periodo_id,career=record.original.carrera_id;
 const existing=await scheduleSlots(period,tx),contractHours=await otherContractedHours(period,tx);
 const proposed=units.filter(unit=>unit.tipo!=='REFERENCIA_AULA').flatMap(unit=>{
  const section=sectionKey(unit.seleccion.seccion),cycle=Number(unit.seleccion.ciclo||unit.ciclo);
  const group=ctx.grupos_importados.find(item=>item.carrera_id===career&&item.ciclo===cycle&&
   sectionKey(item.seccion)===section&&wordKey(item.malla_referencia)===wordKey(unit.malla));
  const groupKey=group?'I:'+group.id:[career,cycle,unit.malla,section].join('|');
  const key='word:'+unit.clave;
  return unit.bloques.filter(block=>!block.horario_pendiente).map((block,index)=>({...block,
   id:key+':'+index,materia_importada_id:key,codigo:unit.codigo||unit.nombre,
   grupos:[groupKey],aula_referencia:block.aula_original,docentes:[],materia_tipo:unit.tipo}));
 });
 const sessions=[...existing,...proposed];
 const byMatter=Map.groupBy(proposed,slot=>slot.materia_importada_id);
 for(const unit of units.filter(unit=>unit.revisar_docente_word)){
  const selected=unit.seleccion.docente_id;
  const teacher=ctx.docentes.find(d=>String(d.docente_id)===String(selected));
  let result;
  if(!unit.codigo&&/^electivo\b/.test(wordKey(unit.nombre)))result={motivo:'COINCIDENCIA_AMBIGUA'};
  else if(!selected){
   if(unit.ficha_docente_ambigua||unit.coincidencias_docente>1)result={motivo:'COINCIDENCIA_AMBIGUA'};
   else if(unit.docente_original)result={motivo:'FICHA_FALTANTE'};
   else result={motivo:'DOCENTE_VACIO'};
  }else if(!eligible(teacher,career))result={motivo:'FICHA_FALTANTE'};
  else if(unit.docente_original&&teacherKey(teacher.nombre_completo)!==teacherKey(unit.docente_original)&&!unit.seleccion.docente_confirmado)
   result={motivo:'COINCIDENCIA_AMBIGUA'};
  else {
   const key='word:'+unit.clave,own=byMatter.get(key)??[];
   const status=await candidateStatus(period,{id:key},teacher,sessions,contractHours,tx);
   const overlappingBlocks=own.some((block,index)=>own.slice(0,index).some(previous=>overlaps(previous,block)));
   const timeIssues=unit.bloques.some(block=>block.horario_pendiente)||overlappingBlocks;
   const {bloqueos,cruces}=assignmentConflicts(sessions,{id:key});
   const conflicts=[...status.motivos,...bloqueos,...cruces.filter(entry=>!entry.autorizado).map(entry=>entry.mensaje)];
   if(timeIssues)conflicts.push('Revisa los intervalos de este curso.');
   if(conflicts.length)result={motivo:'CONFLICTO',detalle:[...new Set(conflicts)].join(' ')};
   else{
    result={docente_id:teacher.docente_id,nombre:teacher.nombre_completo};
    for(const block of own)block.docentes=[teacher.docente_id];
    const hours=own.reduce((total,b)=>total+b.fin-b.inicio,0);
    contractHours.set(teacher.docente_id,(contractHours.get(teacher.docente_id)??0)+hours);
   }
  }
  unit.revision_docente=result;
  unit.estado=result.docente_id?'ASIGNADO':'PENDIENTE';
  if(result.motivo&&!Object.hasOwn(record.resoluciones[unit.clave]??{},'docente_id'))unit.seleccion.docente_id='';
 }
};
export const teacherCandidates=(period,id)=>atomic(async tx=>{
 await writableImportPeriod(period,tx);
 const materia=await materiaOf(period,id,tx),ctx=await context(period,tx);
 const record=await recordOf(period,materia.importacion_id,tx);if(!record.confirmado)conflict('Confirma la importación antes de asignar docentes.');
 if(!editableMatter(materia,ctx.docentes))conflict('Este bloque no admite asignación manual.');
  const group=materia.grupo_importado_id
   ?ctx.grupos_importados.find(g=>String(g.id)===String(materia.grupo_importado_id))
   :ctx.grupos.find(g=>String(g.id)===String(materia.grupo_id));
 if(!group)notFound('No se encontró el grupo del horario importado.');
 const sessions=await scheduleSlots(period,tx);
 const contractHours=await otherContractedHours(period,tx);
 const list=[];
 for(const teacher of ctx.docentes.filter(d=>eligible(d,group.carrera_id))){
  const status=await candidateStatus(period,materia,teacher,sessions,contractHours,tx);
  list.push({id:teacher.docente_id,nombre:teacher.nombre_completo,tipo:teacher.tipo,departamento_id:teacher.departamento_id,departamento:teacher.departamento,...status});
 }
 return list.sort((a,b)=>Number(b.disponible)-Number(a.disponible)||a.nombre.localeCompare(b.nombre));
});
const editableMatter=(matter,teachers)=>matter.tipo==='CLASE'&&(
 ['PENDIENTE','ASIGNADO'].includes(matter.estado)||
 (matter.estado==='FIJO'&&teachers.some(d=>d.docente_id===matter.docente_id&&d.tipo==='NOMBRADO')));
const conflictDescription=({izquierda:left,derecha:right},resources)=>{
 const names=resources.map(r=>r.tipo==='DOCENTE'?'docente '+(r.nombre||r.id):r.tipo==='GRUPO'?'grupo '+r.id:'aula '+(r.nombre||r.id));
 const time=clock(Math.max(left.inicio,right.inicio))+'–'+clock(Math.min(left.fin,right.fin));
 return left.codigo+' y '+right.codigo+': cruce de '+names.join(', ')+' el día '+left.dia+', '+time+'.';
};
const assignmentMatter=async(period,id,tx)=>{
 await writableImportPeriod(period,tx);
 const matter=await materiaOf(period,id,tx);
 if(!(await recordOf(period,matter.importacion_id,tx)).confirmado)conflict('Confirma la importación antes de asignar docentes.');
 const ctx=await context(period,tx);
 if(!editableMatter(matter,ctx.docentes))conflict('Este bloque no admite asignación manual.');
 return {matter,ctx};
};
const assignmentConflicts=(sessions,matter)=>{
 const cruces=[],bloqueos=[];
 for(const entry of scheduleConflicts(sessions)){
  const {izquierda,derecha,recursos}=entry;
  if(izquierda.materia_importada_id!==matter.id&&derecha.materia_importada_id!==matter.id)continue;
  const groups=recursos.filter(resource=>resource.tipo==='GRUPO');
  if(groups.length)bloqueos.push(conflictDescription(entry,groups));
  const room=recursos.filter(resource=>resource.tipo==='AULA');
  if(!room.length)continue;
  const mensaje=conflictDescription(entry,room);
  const practices=[izquierda,derecha].filter(isPracticeBlock);
  if(!practices.length){
   bloqueos.push(mensaje);
   continue;
  }
  cruces.push({
   id:[izquierda.id,derecha.id].sort().join(':'),
   mensaje,autorizado:practices.some(block=>block.aula_autorizada),
   bloque:practices.find(block=>block.materia_importada_id!==matter.id)??practices[0],
  });
 }
 return {cruces,bloqueos:[...new Set(bloqueos)]};
};
export const getAssignmentConflicts=(period,id)=>atomic(async tx=>{
 const {matter}=await assignmentMatter(period,id,tx);
 const {cruces,bloqueos}=assignmentConflicts(await scheduleSlots(period,tx),matter);
 return {cruces:cruces.map(({id,mensaje,autorizado})=>({id,mensaje,autorizado})),bloqueos};
});
const validateTeacher=async(period,matter,teacherId,ctx,tx,approved=[])=>{
 const group=matter.grupo_importado_id
  ?ctx.grupos_importados.find(g=>String(g.id)===String(matter.grupo_importado_id))
  :ctx.grupos.find(g=>String(g.id)===String(matter.grupo_id));
 const teacher=ctx.docentes.find(d=>String(d.docente_id)===teacherId);
 if(!eligible(teacher,group?.carrera_id))invalid('Docente no disponible para esta carrera y semestre.');
 const sessions=await scheduleSlots(period,tx);
 const status=await candidateStatus(period,matter,teacher,sessions,await otherContractedHours(period,tx),tx);
 const {cruces,bloqueos:blocking}=assignmentConflicts(sessions,matter);
 const required=cruces.filter(entry=>!entry.autorizado);
 const consent=new Set(approved);
 const missing=required.filter(entry=>!consent.has(entry.id));
 if(missing.length)blocking.push(...missing.map(entry=>'Autoriza el cruce de aula antes de confirmar. '+entry.mensaje));
 const collisions=new Set(status.conflictos);
 if(collisions.size){
  const own=sessions.filter(slot=>slot.materia_importada_id===matter.id);
  for(const other of sessions.filter(slot=>collisions.has(String(slot.id)))){
   for(const slot of own.filter(slot=>overlaps(slot,other))){
    blocking.push(conflictDescription({izquierda:slot,derecha:other},[{tipo:'DOCENTE',nombre:teacher.nombre_completo}]));
   }
  }
 }
 if(status.aviso_carga)blocking.push(status.aviso_carga);
 if(blocking.length)conflict([...new Set(blocking)].join(' '));
 return {preexistentes:cruces.filter(entry=>entry.autorizado).map(entry=>entry.mensaje),
  blocks:[...new Map(required.map(entry=>[entry.bloque.id,entry.bloque])).values()]};
};
export const validateImportedTeacher=(period,id,body)=>atomic(async tx=>{
 const {matter,ctx}=await assignmentMatter(period,id,tx);
 const teacherId=idOf(body?.docente_id);
 const {preexistentes}=await validateTeacher(period,matter,teacherId,ctx,tx);
 return {docente_anterior_id:matter.docente_id,preexistentes};
});
export const assignImportedTeacher=(period,id,body)=>atomic(async tx=>{
 const {matter,ctx}=await assignmentMatter(period,id,tx);
 if(!body||!Object.hasOwn(body,'docente_id')||Object.keys(body).some(k=>!['docente_id','confirmar','docente_anterior_id','cruces_aula_autorizados'].includes(k)))
  invalid('Solo se permite cambiar el docente de la asignación.');
 const teacherId=body.docente_id===null?null:idOf(body.docente_id);
 if(teacherId){
  if(body.confirmar!==true||!Object.hasOwn(body,'docente_anterior_id'))invalid('Valida y confirma la asignación antes de guardar.');
  const previous=body.docente_anterior_id===null?null:idOf(body.docente_anterior_id);
  if(previous!==matter.docente_id)conflict('La asignación cambió desde la validación. Vuelve a seleccionar y validar el docente.');
  const approved=body.cruces_aula_autorizados??[];
  if(!Array.isArray(approved)||approved.some(value=>typeof value!=='string'||!/^\d+:\d+$/.test(value)))
   invalid('Revisa los cruces de aula autorizados.');
  const {blocks}=await validateTeacher(period,matter,teacherId,ctx,tx,approved);
  for(const block of blocks)await persistRoomAuthorization(block,tx);
  if(matter.estado==='FIJO'&&teacherId===matter.docente_id)return previewFor(await recordOf(period,matter.importacion_id,tx),tx);
 }else if(matter.estado==='FIJO'||matter.origen?.docente_original)conflict('Selecciona un reemplazo para el docente importado.');
 if(matter.estado==='FIJO')await rows("SELECT set_config('app.replace_word_teacher_matter_id',$1,true)",[matter.id],tx);
 await rows(`UPDATE public.horario_materia SET docente_id=$2,estado=$3,disponibilidad_verificada_en=$4 WHERE id=$1`,
  [matter.id,teacherId,teacherId?'ASIGNADO':'PENDIENTE',teacherId?new Date():null],tx);
 await rows('UPDATE public.sesion_horario SET docente_id=$2 WHERE materia_importada_id=$1',[matter.id,teacherId],tx);
 await updatePhase(period,await phaseForSchedule(period,tx),tx);
 return previewFor(await recordOf(period,matter.importacion_id,tx),tx);
});
export const assignImportedRoom=(period,id,body)=>atomic(async tx=>{
 await writableImportPeriod(period,tx);
 const matter=await materiaOf(period,id,tx);
 const record=await recordOf(period,matter.importacion_id,tx);
 if(!record.confirmado||matter.tipo!=='CLASE'||matter.origen?.aula_por_verificar!==true)
  conflict('Este bloque no admite completar el aula.');
 const roomById=Object.hasOwn(body??{},'ambiente_id');
 if(!body||Object.keys(body).length!==1||(!roomById&&!Object.hasOwn(body,'aula')))invalid('Ingresa el aula.');
 const label=typeof body.aula==='string'?body.aula.trim().replace(/\s+/g,' '):'';
 if(!roomById&&(!/[\p{L}\p{N}]/u.test(label)||label.length>120||!hasConfirmedRoom({aula_referencia:label})))
  invalid('Ingresa un aula válida de hasta 120 caracteres.');
 const group=await one('SELECT carrera_id FROM public.horario_grupo_importado WHERE id=$1',[matter.grupo_importado_id],tx);
 if(!group)invalid('No se identificó la carrera del grupo.');
 const catalog=await rows('SELECT id,codigo,nombre,activo,carrera_exclusiva_id FROM public.ambiente',[],tx);
 const exact=catalog.filter(room=>[room.codigo,room.nombre].some(value=>wordKey(value)===wordKey(label)));
 const matches=roomById?catalog.filter(room=>room.id===idOf(body.ambiente_id)):exact.length?exact:matchingRooms(label,catalog);
 const available=matches.filter(room=>room.activo&&(!room.carrera_exclusiva_id||room.carrera_exclusiva_id===group.carrera_id));
 if(available.length>1)invalid('Hay varias aulas con ese nombre. Ingresa el código exacto del aula.');
 if(!available.length&&(roomById||matches.length))invalid('El aula no está activa o habilitada para esta carrera.');
 const room=available[0]??{id:null,codigo:label};
 const sessions=await scheduleSlots(period,tx);
 const editable=sessions.filter(slot=>slot.materia_importada_id===matter.id&&roomEditableSlot(slot));
 if(!editable.length)conflict('Este curso no tiene aulas pendientes ni registradas manualmente.');
 const changes=editable.filter(slot=>slot.ambiente_id!==room.id||slot.aula_referencia!==room.codigo);
 if(!changes.length)return previewFor(record,tx);
 const ids=new Set(changes.map(slot=>slot.id));
 const projected=sessions.map(slot=>ids.has(slot.id)?{...slot,ambiente_id:room.id,aula_referencia:room.codigo,aula_nombre:room.codigo}:slot);
 const conflicts=scheduleConflicts(projected).flatMap(pair=>{
  if(!ids.has(pair.izquierda.id)&&!ids.has(pair.derecha.id))return [];
  const rooms=pair.recursos.filter(resource=>resource.tipo==='AULA').map(resource=>({...resource,nombre:room.codigo}));
  return rooms.length?[conflictDescription(pair,rooms)]:[];
 });
 if(conflicts.length)conflict([...new Set(conflicts)].join(' '));
 await rows("SELECT set_config('app.assign_word_room_matter_id',$1,true)",[matter.id],tx);
 await rows('UPDATE public.sesion_horario SET ambiente_id=$2,aula_referencia=$3,aula_manual=true WHERE id=ANY($1::bigint[])',
  [[...ids],room.id,room.codigo],tx);
 return previewFor(record,tx);
});
const isPracticeBlock=slot=>slot.materia_tipo==='CLASE'&&slot.carrera_id!=null&&
 /\b(?:p\s*p\s*p|practicas?\s+pre\s*profesional(?:es)?)\b/.test(wordKey(slot.materia_nombre));

const persistRoomAuthorization=(block,tx)=>rows(`INSERT INTO public.horario_cruce_aula_autorizado(sesion_id,periodo_id,carrera_id)
 VALUES($1,$2,$3) ON CONFLICT(sesion_id) DO NOTHING`,[block.id,block.periodo_id,block.carrera_id],tx);

export const saveRoomConflictAuthorization=(period,id,body)=>atomic(async tx=>{
 await writableImportPeriod(period,tx);
 id=idOf(id);
 if(typeof body?.autorizado!=='boolean')invalid('Indica si autorizas el cruce de aula.');
 const slots=await scheduleSlots(period,tx);
 const block=slots.find(slot=>slot.id===id);
 if(!block)notFound('No se encontró el bloque del semestre.');
 if(!isPracticeBlock(block))invalid('La autorización solo se aplica a bloques de prácticas preprofesionales.');
 const conflicts=scheduleConflicts(slots).filter(({izquierda,derecha})=>izquierda.id===id||derecha.id===id);
 if(!conflicts.some(entry=>entry.recursos.some(resource=>resource.tipo==='AULA')))
  conflict('El bloque no tiene un cruce de aula que autorizar.');
 if(body.autorizado){
  await persistRoomAuthorization(block,tx);
 }else{
  await rows('DELETE FROM public.horario_cruce_aula_autorizado WHERE sesion_id=$1 AND periodo_id=$2 AND carrera_id=$3',
   [id,block.periodo_id,block.carrera_id],tx);
 }
 return {autorizado:body.autorizado};
});

export const reviewImportedSchedule=async(period,tx,{actualizarVinculos=false}={})=>{
 const imports=await rows('SELECT id,confirmado FROM public.horario_importacion WHERE periodo_id=$1',[idOf(period)],tx);
 const phase=await one('SELECT horario_estado,carga_generada_en FROM public.periodo_academico WHERE id=$1',[idOf(period)],tx);
 const materias=await rows(`SELECT m.*,d.nombre_completo docente,COALESCE(sum(EXTRACT(epoch FROM(s.hora_fin-s.hora_inicio))/3600),0)::float8 horas
  FROM public.horario_materia m LEFT JOIN public.sesion_horario s ON s.materia_importada_id=m.id LEFT JOIN public.docente d ON d.id=m.docente_id WHERE m.periodo_id=$1 AND ${visibleMatter('m')} GROUP BY m.id,d.nombre_completo ORDER BY m.id`,[period],tx);
 const conflictos=[];
 const catalogChecks=await rows(`WITH imported AS (
  SELECT DISTINCT a.id,a.codigo,a.nombre,a.ciclo,a.carrera_id,a.asignatura_id,
   c.codigo='CPG' AND a.malla_referencia ~ '^20[0-9]{2}$' requiere_catalogo,
   (m.origen->>'codigos_compartidos'='true' OR m.origen->>'electivo_compartido'='true') codigos_compartidos
  FROM public.horario_materia m JOIN public.horario_materia_asignatura x ON x.materia_id=m.id
  JOIN public.horario_asignatura_importada a ON a.id=x.asignatura_importada_id
  JOIN public.carrera c ON c.id=a.carrera_id
  LEFT JOIN public.asignatura_semestral k ON k.id=a.asignatura_id AND k.periodo_id=m.periodo_id AND k.activa
  WHERE m.periodo_id=$1 AND m.tipo='CLASE' AND ${visibleMatter('m')} AND (k.id IS NULL OR m.origen->>'codigos_compartidos'='true' OR m.origen->>'electivo_compartido'='true')
 )
 SELECT i.*,matches.total,matches.candidato_id FROM imported i
 CROSS JOIN LATERAL (
  SELECT count(*)::int total,min(a.id) candidato_id
  FROM public.asignatura_semestral a JOIN public.plan_estudio p ON p.id=a.plan_id
  WHERE a.periodo_id=$1 AND (i.asignatura_id IS NULL OR i.codigos_compartidos) AND NULLIF(btrim(i.codigo),'') IS NOT NULL
   AND a.activa AND upper(btrim(a.codigo))=upper(btrim(i.codigo))
   AND a.ciclo=i.ciclo AND p.carrera_id=i.carrera_id
 ) matches ORDER BY i.ciclo,i.codigo,i.nombre`,[period],tx);
 for(const item of catalogChecks){
  const label=(item.codigo?item.codigo+' · ':'')+item.nombre+' (ciclo '+item.ciclo+'): ';
  if(!item.codigo?.trim())conflictos.push(label+'falta el código de asignatura para vincularla al catálogo.');
  else if(item.total>1)conflictos.push(label+'varias fichas activas coinciden en código, escuela y ciclo. Revisa el vínculo.');
  else if(item.total===1){
   if(actualizarVinculos&&item.asignatura_id!==item.candidato_id)
    await rows('UPDATE public.horario_asignatura_importada SET asignatura_id=$2 WHERE id=$1',[item.id,item.candidato_id],tx);
  }else if(item.requiere_catalogo||item.asignatura_id||item.codigos_compartidos)conflictos.push(label+'falta una ficha activa en el catálogo.');
 }
 for(const m of materias.filter(m=>m.estado==='ASIGNADO'&&!m.disponibilidad_verificada_en))
  conflictos.push(m.origen.codigo+': confirma la disponibilidad registrada del docente antes de finalizar.');
 for(const m of materias.filter(m=>m.tipo==='CLASE')){
  const expected=Number(m.horas_academicas??m.horas??0);
  if(expected<=0||Number(m.horas)!==expected)conflictos.push((m.origen.codigo||m.origen.nombre)+': revisa las horas de sus bloques en el Word.');
 }
 const slots=await scheduleSlots(period,tx);
 for(const slot of slots.filter(slot=>slot.materia_importada_id&&slot.materia_tipo==='CLASE'&&slotWithoutRoom(slot)))
  conflictos.push(`${slot.codigo}: falta identificar el aula del bloque del día ${slot.dia} a las ${clock(slot.inicio)}.`);
 const roomExceptions=new Map();
 for(const entry of scheduleConflicts(slots).filter(pair=>pair.izquierda.materia_importada_id||pair.derecha.materia_importada_id)){
  const room=entry.recursos.filter(r=>r.tipo==='AULA');
  const groups=entry.recursos.filter(r=>r.tipo==='GRUPO');
  const teachers=entry.recursos.filter(r=>r.tipo==='DOCENTE');
  if(groups.length)conflictos.push('Cruce preexistente en los bloques del horario. '+conflictDescription(entry,groups));
  if(teachers.length)conflictos.push(conflictDescription(entry,teachers));
  if(!room.length)continue;
  const message=conflictDescription(entry,room);
  const practices=[entry.izquierda,entry.derecha].filter(isPracticeBlock);
  const authorized=practices.some(block=>block.aula_autorizada);
  if(!authorized)conflictos.push(practices.length?message:'Cruce preexistente en los bloques del horario. '+message);
  for(const block of practices){
   if(!roomExceptions.has(block.id))roomExceptions.set(block.id,{
    sesion_id:block.id,codigo:block.codigo,nombre:block.materia_nombre,carrera:block.carrera_nombre,
    autorizado:block.aula_autorizada,cruces:[],
   });
   roomExceptions.get(block.id).cruces.push(message);
  }
 }
 const profiles=await getTeachingStaff(period,tx,true);
 const directed=await listDirectedCourses(period,tx);
 const assigned=[...materias.filter(m=>m.docente_id),...directed];
 const teachers=[...Map.groupBy(assigned,m=>m.docente_id)].map(([id,items])=>{
  const p=profiles.find(p=>p.docente_id===id),horas=items.reduce((n,m)=>n+m.horas,0);
  if(!p||!p.activo||p.suspendido||p.situacion!=='DOCENCIA'||p.tipo==='JP')conflictos.push(items[0].docente+': revisa su ficha semestral y disponibilidad.');
  if(p?.tipo!=='CONTRATADO'&&p?.jornada&&horas>p.jornada)conflictos.push(items[0].docente+': supera su jornada de '+p.jornada+' h.');
  return {id,nombre:items[0].docente,horas,minimo:p?.tipo!=='EXTERNO'&&p?.jornada?Number(p.jornada)/2:null,tipo:p?.tipo};
 });
 const contractHours=await otherContractedHours(period,tx,directed);
 const teacherIndexes=new Map(teachers.map((teacher,index)=>[teacher.id,index]));
 for(const profile of profiles.filter(p=>p.tipo==='CONTRATADO')){
  const id=profile.docente_id,index=teacherIndexes.get(id);
  const horas=contractHours.get(id)??0;
  if(index===undefined && !horas && (!profile.activo||profile.suspendido||profile.situacion!=='DOCENCIA'))continue;
  const contract=contractedLoad(profile,horas);
  if(!contract)continue;
  const nombre=profile.nombre_completo;
  const issue=contractedLoadIssue(profile,horas,contract);
  if(issue)conflictos.push(issue);
  const summary={id,nombre,horas,tipo:profile.tipo,...contract};
  if(index===undefined)teachers.push(summary);
  else teachers[index]=summary;
 }
 return {importaciones:imports,total:materias.filter(m=>m.tipo==='CLASE').length,fijos:materias.filter(m=>m.estado==='FIJO').length,
  asignados:materias.filter(m=>m.estado==='ASIGNADO').length,pendientes:materias.filter(m=>m.estado==='PENDIENTE').length,
  conflictos:[...new Set(conflictos)],cruces_aula_practicas:[...roomExceptions.values()],docentes:teachers,horario_estado:phase?.horario_estado,carga_generada:Boolean(phase?.carga_generada_en)};
};
export const finalizeImportedSchedule=period=>atomic(async tx=>{
 await writableImportPeriod(period,tx);const review=await reviewImportedSchedule(period,tx,{actualizarVinculos:true});
 if(!review.importaciones.length||review.importaciones.some(i=>!i.confirmado)||review.pendientes||review.conflictos.length)conflict('Resuelve las importaciones, docentes pendientes y conflictos antes de finalizar.');
 await rows("UPDATE public.periodo_academico SET horario_estado='FINALIZADO' WHERE id=$1",[period],tx);return {...review,horario_estado:'FINALIZADO'};
});
export const generateImportedLoad=period=>atomic(async tx=>{
 const p=await periodOf(period,tx,true),state=await one('SELECT horario_estado FROM public.periodo_academico WHERE id=$1',[period],tx);
 if(state.horario_estado!=='FINALIZADO')conflict('Primero finaliza el horario.');
 const review=await reviewImportedSchedule(period,tx);if(review.pendientes||review.conflictos.length)conflict('El horario requiere revisión.');
 const generated=(await listDirectedCourses(period,tx)).map(item=>directedAssignmentId(item.id));
 for(const m of (await rows(`SELECT m.* FROM public.horario_materia m WHERE periodo_id=$1 AND tipo='CLASE' AND ${visibleMatter('m')} ORDER BY id`,[period],tx))){
  const offers=await rows('SELECT oferta_id FROM public.horario_materia_oferta WHERE materia_id=$1 ORDER BY oferta_id',[m.id],tx),ids=offers.map(o=>o.oferta_id);
  const profile=await one('SELECT id,tipo FROM public.docente_periodo WHERE periodo_id=$1 AND docente_id=$2',[period,m.docente_id],tx);
  if(!profile)invalid('Falta la ficha semestral de un docente del horario.');
  const sharedCodes=hasSharedCodes(m.origen);
  const sharedHours=m.modalidad==='FUSION'&&m.fusion_id&&(!sharedCodes||ids.length)
   ?(await one("SELECT (detalle_legacy->>'horas_compartidas')::int horas_compartidas FROM public.horario_fusion WHERE fusion_legacy_id=$1 AND periodo_id=$2",[m.fusion_id,period],tx))?.horas_compartidas
   :null;
  if(!ids.length){
   const wordHours=Number(m.horas_academicas);
   const expectedHours=Number(sharedHours??wordHours);
   const existing=await one('SELECT * FROM public.carga_horario_generada WHERE materia_importada_id=$1',[m.id],tx);
   if(existing){
    if(String(existing.periodo_id)!==String(period)||String(existing.docente_id)!==String(m.docente_id)||
      String(existing.docente_periodo_id)!==String(profile.id)||
      (!sharedCodes&&(existing.modalidad!==m.modalidad||![expectedHours,wordHours].includes(Number(existing.horas_semanales)))))
     conflict('La carga generada difiere del horario para '+(m.origen.codigo||m.origen.nombre)+'. No se sobrescribió.');
    generated.push('WORD-'+m.id);
   }else{
    await putRow('carga_horario_generada',{periodo_id:period,materia_importada_id:m.id,
     docente_periodo_id:profile.id,docente_id:m.docente_id,rol:'DOCENTE',modalidad:sharedCodes?'REGULAR':m.modalidad,horas_semanales:expectedHours},tx);
    generated.push('WORD-'+m.id);
   }
   continue;
  }
   const existing=await rows(`SELECT DISTINCT a.* FROM public.asignacion_carga a JOIN public.asignacion_oferta x ON x.asignacion_id=a.id
    WHERE a.periodo_id=$2 AND a.rol='DOCENTE' AND x.oferta_id=ANY($1::bigint[])`,[ids,period],tx);
   const expectedHours=m.modalidad==='FUSION'
    ?Number(sharedHours)
    :m.modalidad==='DIRIGIDO'?Number(m.origen.horas_dirigido):Number((await one('SELECT a.horas_computables FROM public.oferta_curso o JOIN public.asignatura_semestral a ON a.id=o.asignatura_id AND a.periodo_id=o.periodo_id WHERE o.id=$1',[ids[0]],tx))?.horas_computables);
  let assignment;
  if(existing.length){
   const assignedOffers=existing.length===1?await rows('SELECT oferta_id FROM public.asignacion_oferta WHERE asignacion_id=$1 ORDER BY oferta_id',[existing[0].id],tx):[];
    if(existing.length!==1||String(existing[0].docente_id)!==String(m.docente_id)||existing[0].modalidad!==m.modalidad||
      String(existing[0].fusion_id??'')!==String(m.fusion_id??'')||Number(existing[0].horas_semanales)!==expectedHours||
      JSON.stringify(assignedOffers.map(o=>String(o.oferta_id)).sort())!==JSON.stringify([...ids].map(String).sort()))
      conflict('La carga previa difiere del horario para '+m.origen.codigo+'. No se sobrescribió.');
   assignment=existing[0];
  }else assignment=await saveAssignmentForPeriod(p,{docente_periodo_id:profile.id,modalidad:m.modalidad,oferta_ids:ids,fusion_id:m.fusion_id,
   horas_asignadas:m.modalidad==='DIRIGIDO'?Number(m.origen.horas_dirigido):undefined,observaciones:'Carga generada desde el horario Word finalizado'},null,tx,{external:profile.tipo==='EXTERNO',fromImported:true});
  await rows('UPDATE public.horario_materia SET asignacion_id=$2 WHERE id=$1',[m.id,assignment.id],tx);
  await rows('UPDATE public.sesion_horario SET asignacion_id=$2 WHERE materia_importada_id=$1',[m.id,assignment.id],tx);
  generated.push(assignment.id);
 }
  await validateCompletedContractedLoads(p.id,tx);
 await rows('UPDATE public.periodo_academico SET carga_completa=true,carga_generada_en=COALESCE(carga_generada_en,now()) WHERE id=$1',[p.id],tx);
  return {asignaciones:[...new Set(generated)],resumen:review,carga_generada:true};
});

export const specialtyData=async()=>({especialidades:await rows('SELECT * FROM public.especialidad ORDER BY nombre'),
 docentes:await rows('SELECT id,nombre_completo nombre FROM public.docente ORDER BY nombre_completo'),
 asignaturas:await rows(`SELECT a.id,a.codigo||' · '||a.nombre||' · '||c.codigo||' · '||p.codigo nombre FROM public.asignatura a JOIN public.plan_estudio p ON p.id=a.plan_id JOIN public.carrera c ON c.id=p.carrera_id ORDER BY c.codigo,a.codigo`),
 docente_especialidad:await rows('SELECT * FROM public.docente_especialidad'),asignatura_especialidad:await rows('SELECT * FROM public.asignatura_especialidad')});
export const saveSpecialty=body=>atomic(async tx=>{if(typeof body?.nombre!=='string'||!body.nombre.trim()||body.nombre.length>150)invalid('Indica el nombre de la especialidad.');return putRow('especialidad',{nombre:body.nombre.trim()},tx);});
export const linkSpecialties=(entity,id,body)=>atomic(async tx=>{
 if(!['docente','asignatura'].includes(entity)||!Array.isArray(body?.especialidad_ids))invalid('Selección inválida.');
 const selected=[...new Set(body.especialidad_ids.map(idOf))];
 await rows(`DELETE FROM public.${entity}_especialidad WHERE ${entity}_id=$1`,[idOf(id)],tx);
 for(const specialty of selected)await rows(`INSERT INTO public.${entity}_especialidad(${entity}_id,especialidad_id) VALUES($1,$2)`,[id,specialty],tx);
 return {guardado:true};
});
