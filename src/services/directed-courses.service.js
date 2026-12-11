import { atomic, conflict, idOf, invalid, localDepartmentId, notFound, one, periodOf, rows } from './database.js';

export const directedCourseHours = 2;
export const directedAssignmentId = id => 'DIRIGIDO-'+id;

export const listDirectedCourses = (period,tx,career=null) => rows(`
  SELECT cd.*,d.docente_id,p.nombre_completo docente,a.codigo,a.nombre,a.ciclo,a.creditos,
    a.horas_teoria teoria,a.horas_practica practica,a.horas_laboratorio laboratorio,
    pl.codigo plan,c.codigo carrera,c.nombre carrera_nombre
  FROM public.curso_dirigido cd
  JOIN public.docente_periodo d ON d.id=cd.docente_periodo_id
  JOIN public.docente p ON p.id=d.docente_id
  JOIN public.asignatura_semestral a ON a.id=cd.asignatura_id AND a.periodo_id=cd.periodo_id
  JOIN public.plan_estudio pl ON pl.id=a.plan_id
  JOIN public.carrera c ON c.id=cd.carrera_id
  WHERE cd.periodo_id=$1 AND ($2::bigint IS NULL OR cd.carrera_id=$2)
  ORDER BY a.codigo,p.nombre_completo,cd.id`,[idOf(period),career],tx);

const courseChoices=(period,career,tx)=>rows(`
  SELECT a.id,a.codigo,a.nombre,pl.codigo plan FROM public.asignatura_semestral a
  JOIN public.plan_estudio pl ON pl.id=a.plan_id
  WHERE pl.carrera_id=$1 AND a.periodo_id=$2 AND a.activa ORDER BY a.codigo,pl.codigo`,[career,period],tx);
const teacherChoices=async(period,tx)=>rows(`
  SELECT d.id,p.nombre_completo nombre FROM public.docente_periodo d
  JOIN public.docente p ON p.id=d.docente_id
  WHERE d.periodo_id=$1 AND d.tipo IN ('NOMBRADO','CONTRATADO') AND d.situacion='ACTIVO'
    AND NOT d.suspendido AND p.activo AND (p.departamento_id IS NULL OR p.departamento_id=$2)
  ORDER BY p.nombre_completo,d.id`,[period,await localDepartmentId(tx)],tx);

export const readDirectedCourses = async (periodId,careerId) => {
  const period=await periodOf(periodId),career=idOf(careerId);
  const [registros,asignaturas,docentes]=await Promise.all([
    listDirectedCourses(period.id,undefined,career),courseChoices(period.id,career),teacherChoices(period.id),
  ]);
  return {registros,asignaturas,docentes,horas:directedCourseHours,
    editable:period.estado==='ABIERTO'&&period.horario_estado!=='FINALIZADO'};
};

const editablePeriod=async(id,tx)=>{
  const period=await periodOf(id,tx,true);
  if(period.horario_estado==='FINALIZADO')conflict('El horario está finalizado. Los cursos dirigidos quedan protegidos.');
  return period.id;
};
const lookup=async(period,career,id,tx)=>{
  const record=await one('SELECT id FROM public.curso_dirigido WHERE periodo_id=$1 AND carrera_id=$2 AND id=$3',
    [period,career,idOf(id)],tx);
  if(!record)notFound('No se encontró el curso dirigido en esta escuela y semestre.');
  return record.id;
};

export const saveDirectedCourse = (periodId,careerId,body,id) => atomic(async tx=>{
  const period=await editablePeriod(periodId,tx),career=idOf(careerId);
  const course=idOf(body?.asignatura_id),teacher=idOf(body?.docente_periodo_id);
  if(!(await courseChoices(period,career,tx)).some(item=>item.id===course))invalid('Selecciona una asignatura activa de la escuela.');
  if(!(await teacherChoices(period,tx)).some(item=>item.id===teacher))invalid('Selecciona un docente activo con docencia en el semestre.');
  const previous=id?await lookup(period,career,id,tx):null;
  const duplicate=await one(`SELECT 1 FROM public.curso_dirigido
    WHERE periodo_id=$1 AND carrera_id=$2 AND asignatura_id=$3 AND id IS DISTINCT FROM $4::bigint`,
    [period,career,course,previous],tx);
  if(duplicate)conflict('Ya existe un dirigido de esta asignatura en la escuela y semestre.');
  const [record]=previous
    ?await rows(`UPDATE public.curso_dirigido SET asignatura_id=$2,docente_periodo_id=$3
      WHERE id=$1 RETURNING *`,[previous,course,teacher],tx)
    :await rows(`INSERT INTO public.curso_dirigido(periodo_id,carrera_id,asignatura_id,docente_periodo_id)
      VALUES($1,$2,$3,$4) RETURNING *`,[period,career,course,teacher],tx);
  return record;
});

export const removeDirectedCourse = (periodId,careerId,id) => atomic(async tx=>{
  const period=await editablePeriod(periodId,tx),career=idOf(careerId);
  const record=await lookup(period,career,id,tx);
  await rows('DELETE FROM public.curso_dirigido WHERE id=$1',[record],tx);
});
