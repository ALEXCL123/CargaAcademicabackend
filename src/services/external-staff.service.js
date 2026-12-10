import { atomic, idOf, invalid, one, periodOf, rows } from './database.js';
import { deleteTeacher, inspectTeacherDeletion, teacherInScope } from './teacher-deletion.service.js';

export const inspectExternalStaffDeletion=id=>inspectTeacherDeletion(id,{external:true});
export const deleteExternalStaff=(id,revision)=>deleteTeacher(id,revision,{external:true});
export const suspendExternalStaff=(id,body)=>atomic(async tx=>{
  await teacherInScope(id,tx,true);
  const period=await periodOf(body?.periodo_id,tx,true);
  if (typeof body.suspendido!=='boolean') invalid('Indica si deseas suspender o reactivar al docente.');
  const profile=await one("SELECT id FROM public.docente_periodo WHERE docente_id=$1 AND periodo_id=$2 AND tipo='EXTERNO'",[idOf(id),period.id],tx);
  if (!profile) invalid('Registra primero la carrera del docente en este semestre.');
  await rows('UPDATE public.docente_periodo SET suspendido=$2 WHERE id=$1',[profile.id,body.suspendido],tx);
  return {docente_id:idOf(id),periodo_id:period.id,suspendido:body.suspendido};
});


