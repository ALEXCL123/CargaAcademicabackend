import { createHash } from 'node:crypto';
import db from '../config/db.js';
import { atomic, conflict, idOf, invalid, notFound, one, rows } from './database.js';
import { removeImportRows } from './imported-schedule.service.js';

const relatedCounts = {
  importaciones:['horario_importacion'],
  bloques:['sesion_horario'],
  asignaturas_horario:['horario_materia'],
  asignaciones:['asignacion_carga'],
  dirigidos:['curso_dirigido'],
  carga_generada:['carga_horario_generada'],
  fichas_docentes:['docente_periodo'],
  asignaturas_registradas:['periodo_asignatura_registro'],
  combinaciones_permitidas:['periodo_fusion_permitida'],
  ofertas:['oferta_curso'],
  grupos:['grupo_academico','horario_grupo_importado'],
  fusiones:['horario_fusion','fusion'],
  documentos:['documento_horario'],
  revision:['revision_nota','revision_requisito'],
  cruces_autorizados:['horario_cruce_aula_autorizado'],
  referencias:['asignacion_jp','asignacion_oferta','horario_asignatura_importada',
    'horario_materia_asignatura','horario_materia_oferta','ocupacion_docente','ocupacion_grupo'],
};
const countsProjection = Object.entries(relatedCounts).map(([key,tables]) =>
  tables.map(table=>`(SELECT count(*) FROM public.${table} WHERE periodo_id=p.id)`).join(' + ')+` AS ${key}`).join(', ');

// The Word deletion service removes its protected rows first. Foreign keys
// take care of links such as ocupaciones, asignacion_jp and fusion_asignatura.
const remainingPeriodTables = ['sesion_horario','carga_horario_generada','asignacion_carga','fusion',
  'documento_horario','revision_nota','revision_requisito','oferta_curso','grupo_academico',
  'curso_dirigido','docente_periodo'];

const deletionImpact = async (id,tx) => {
  const record=await one(`SELECT p.id,p.anio,p.numero AS semestre,
    concat(p.anio,'-',CASE p.numero WHEN 1 THEN 'I' WHEN 2 THEN 'II' ELSE p.numero::text END) AS nombre,
    p.estado,p.horario_estado,p.activo,p.carga_completa,p.carga_generada_en,
    (p.encabezado ?| ARRAY['carga','horario']) AS historico,
    ${countsProjection}
    FROM public.periodo_academico p WHERE p.id=$1`,[id],tx);
  if(!record)notFound('El semestre no existe.');
  const {id:periodId,anio,semestre,nombre}=record;
  const counts=Object.fromEntries(Object.keys(relatedCounts).map(key=>[key,Number(record[key])]));
  const revision=createHash('sha256').update(JSON.stringify(record)).digest('hex');
  return {periodo:{id:periodId,anio,semestre,nombre},conteos:counts,historico:Boolean(record.historico),
    contiene_datos:Boolean(record.historico||record.carga_generada_en||Object.values(counts).some(count=>count>0)),revision};
};

export const inspectPeriodDeletion = (id) =>
  db.transaction({isolationLevel:'REPEATABLE READ',readOnly:true},tx=>deletionImpact(idOf(id),tx));

export const deletePeriod = (id,confirmation) => atomic(async tx=>{
  const periodId=idOf(id);
  if(!await one('SELECT id FROM public.periodo_academico WHERE id=$1 FOR UPDATE',[periodId],tx))
    notFound('El semestre no existe.');
  const impact=await deletionImpact(periodId,tx);
  if(confirmation?.revision!==impact.revision)
    conflict('Los datos del semestre cambiaron. Revisa nuevamente el resumen antes de eliminarlo.');
  const name=typeof confirmation?.nombre==='string' ? confirmation.nombre.trim() : '';
  if(impact.contiene_datos&&name!==impact.periodo.nombre)
    invalid('Escribe el nombre exacto del semestre para confirmar la eliminación.');

  for(const record of await rows('SELECT id FROM public.horario_importacion WHERE periodo_id=$1 ORDER BY id',[periodId],tx)){
    await removeImportRows(periodId,record,tx);
  }
  const documents=await rows('SELECT DISTINCT documento_id FROM public.documento_horario WHERE periodo_id=$1',[periodId],tx);
  for(const table of remainingPeriodTables){
    await rows(`DELETE FROM public.${table} WHERE periodo_id=$1`,[periodId],tx);
  }
  if(documents.length)await rows(`DELETE FROM public.documento d WHERE d.id=ANY($1::bigint[])
    AND NOT EXISTS (SELECT 1 FROM public.documento_horario h WHERE h.documento_id=d.id)
    AND NOT EXISTS (SELECT 1 FROM public.plan_estudio p WHERE p.resolucion_id=d.id)
    AND NOT EXISTS (SELECT 1 FROM public.fusion f WHERE f.resolucion_id=d.id)`,[documents.map(row=>row.documento_id)],tx);
  const removed=await one('DELETE FROM public.periodo_academico WHERE id=$1 RETURNING id',[periodId],tx);
  if(!removed)notFound('El semestre no existe.');
});
