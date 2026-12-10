import { createHash } from 'node:crypto';
import { atomic, conflict, idOf, localDepartmentId, notFound, one, rows } from './database.js';
import { cleanExternalStaffSnapshot as cleanTeacherSnapshot } from './external-staff-snapshot.js';

export const teacherInScope=async(id,tx,external=false)=>{
  const person=await one('SELECT id,nombres,apellidos,nombre_completo,departamento_id,activo FROM public.docente WHERE id=$1',[idOf(id)],tx);
  const isExternal=person?.departamento_id!=null && person.departamento_id!==await localDepartmentId(tx);
  if (!person || isExternal!==external) notFound('No se encontró el docente.');
  return person;
};
const impactFor=async(id,tx,external)=>{
  const docente=await teacherInScope(id,tx,external);
  const fichas=await rows('SELECT id,periodo_id,tipo,suspendido FROM public.docente_periodo WHERE docente_id=$1 ORDER BY id',[docente.id],tx);
  const asignaciones=await rows(`SELECT a.id,a.periodo_id,a.modalidad,a.horas_semanales,
    ARRAY(SELECT m.codigo||' — '||m.nombre FROM public.asignacion_oferta x JOIN public.oferta_curso o ON o.id=x.oferta_id
      JOIN public.asignatura m ON m.id=o.asignatura_id WHERE x.asignacion_id=a.id ORDER BY o.id) cursos
    FROM public.asignacion_carga a WHERE a.docente_id=$1 ORDER BY a.id`,[docente.id],tx);
  const bloques=await rows(`SELECT s.id,s.periodo_id,s.asignacion_id,s.dia,s.hora_inicio,s.hora_fin,r.codigo aula
    FROM public.sesion_horario s LEFT JOIN public.ambiente r ON r.id=s.ambiente_id
    WHERE s.docente_id=$1 OR s.asignacion_id=ANY($2::bigint[]) ORDER BY s.id`,[docente.id,asignaciones.map(a=>a.id)],tx);
  const participaciones=await rows(`SELECT j.asignacion_id id,j.periodo_id FROM public.asignacion_jp j
    WHERE j.docente_periodo_id=ANY($1::bigint[]) ORDER BY j.asignacion_id`,[fichas.map(p=>p.id)],tx);
  const ocupaciones=await rows(`SELECT o.sesion_id id,o.periodo_id FROM public.ocupacion_docente o
    WHERE o.docente_id=$1 ORDER BY o.sesion_id`,[docente.id],tx);
  const periods=[...new Set([...fichas,...asignaciones,...bloques,...participaciones,...ocupaciones].map(p=>p.periodo_id))];
  const periodos=await rows(`SELECT id,anio,numero semestre,estado,md5(encabezado::text) historial_version FROM public.periodo_academico p
    WHERE id=ANY($1::bigint[]) OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p.encabezado->'horario'->'docentes','[]')) d
      WHERE d->>'docente_id'=$2) OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p.encabezado->'carga'->'docentes','[]')) d
      WHERE d->>'docente_id'=$2) ORDER BY anio,numero,id`,[periods,docente.id],tx);
  const impact={docente,fichas,asignaciones,bloques,participaciones,ocupaciones,periodos};
  return {...impact,revision:createHash('sha256').update(JSON.stringify(impact)).digest('hex')};
};
export const inspectTeacherDeletion=(id,{external=false}={})=>atomic(tx=>impactFor(id,tx,external));
export const deleteTeacher=(id,revision,{external=false}={})=>atomic(async tx=>{
  const impact=await impactFor(id,tx,external);
  if (revision!==impact.revision) conflict('Los vínculos del docente cambiaron. Revisa nuevamente el impacto antes de eliminar.');
  await rows('DELETE FROM public.sesion_horario WHERE id=ANY($1::bigint[])',[impact.bloques.map(s=>s.id)],tx);
  await rows('DELETE FROM public.ocupacion_docente WHERE docente_id=$1',[impact.docente.id],tx);
  await rows('DELETE FROM public.asignacion_jp WHERE docente_periodo_id=ANY($1::bigint[])',[impact.fichas.map(p=>p.id)],tx);
  await rows('DELETE FROM public.asignacion_carga WHERE id=ANY($1::bigint[])',[impact.asignaciones.map(a=>a.id)],tx);
  await rows('DELETE FROM public.docente_periodo WHERE docente_id=$1',[impact.docente.id],tx);
  await rows('DELETE FROM public.docente WHERE id=$1',[impact.docente.id],tx);
  const periods=impact.periodos.map(p=>p.id);
  const snapshots=await rows('SELECT id,encabezado FROM public.periodo_academico WHERE id=ANY($1::bigint[]) AND encabezado IS NOT NULL',[periods],tx);
  for (const snapshot of snapshots) await rows('UPDATE public.periodo_academico SET encabezado=$2 WHERE id=$1',
    [snapshot.id,JSON.stringify(cleanTeacherSnapshot(snapshot.encabezado,impact))],tx);
  await rows('UPDATE public.periodo_academico SET carga_completa=false WHERE id=ANY($1::bigint[])',[periods],tx);
});

