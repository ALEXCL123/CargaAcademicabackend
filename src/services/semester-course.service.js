import { conflict, one, rows } from './database.js';

export const registerSemesterCourse = (period,id,tx) => rows(`
  INSERT INTO public.periodo_asignatura_registro(periodo_id,asignatura_id,plan_id,departamento_id,codigo,nombre,
    ciclo,creditos,horas_teoria,horas_practica,horas_laboratorio,horas_computables,requisito_texto,activa)
  SELECT $1,id,plan_id,departamento_id,codigo,nombre,ciclo,creditos,horas_teoria,horas_practica,horas_laboratorio,
    horas_computables,requisito_texto,activa FROM public.asignatura WHERE id=$2
  ON CONFLICT(periodo_id,asignatura_id) DO NOTHING`,[period,id],tx);

export const copySemesterCourses = (source,target,tx) => rows(`
  INSERT INTO public.periodo_asignatura_registro(periodo_id,asignatura_id,plan_id,departamento_id,codigo,nombre,
    ciclo,creditos,horas_teoria,horas_practica,horas_laboratorio,horas_computables,requisito_texto,activa,origen,campos_word)
  SELECT $1,asignatura_id,plan_id,departamento_id,codigo,nombre,ciclo,creditos,horas_teoria,horas_practica,
    horas_laboratorio,horas_computables,requisito_texto,activa,'COPIA',campos_word
  FROM public.periodo_asignatura_registro WHERE periodo_id=$2`,[target,source],tx);

export const readSemesterCourse = (period,id,tx) => one(`SELECT id,plan_id,departamento_id,codigo,nombre,ciclo,creditos,
  horas_teoria teoria,horas_practica practica,horas_laboratorio laboratorio,horas_computables horas,
  requisito_texto requisito,activa activo FROM public.asignatura_semestral WHERE periodo_id=$1 AND id=$2`,[period,id],tx);

export const writeSemesterCourse = async (period,course,tx) => {
  const old=await readSemesterCourse(period,course.id,tx);
  if (old && (old.plan_id!==course.plan_id || old.ciclo!==course.ciclo) && await one(`SELECT 1 FROM (
    SELECT asignatura_id FROM public.oferta_curso WHERE periodo_id=$1 AND asignatura_id=$2
    UNION ALL SELECT asignatura_id FROM public.horario_asignatura_importada WHERE periodo_id=$1 AND asignatura_id=$2
    UNION ALL SELECT asignatura_id FROM public.curso_dirigido WHERE periodo_id=$1 AND asignatura_id=$2
    ) usos LIMIT 1`,[period,course.id],tx)) conflict('La ficha tiene programación o usos en este semestre. Conserva su malla y ciclo.');
  await rows(`INSERT INTO public.periodo_asignatura_registro(periodo_id,asignatura_id,plan_id,departamento_id,codigo,nombre,
    ciclo,creditos,horas_teoria,horas_practica,horas_laboratorio,horas_computables,requisito_texto,activa)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    ON CONFLICT(periodo_id,asignatura_id) DO UPDATE SET plan_id=EXCLUDED.plan_id,departamento_id=EXCLUDED.departamento_id,
    codigo=EXCLUDED.codigo,nombre=EXCLUDED.nombre,ciclo=EXCLUDED.ciclo,creditos=EXCLUDED.creditos,
    horas_teoria=EXCLUDED.horas_teoria,horas_practica=EXCLUDED.horas_practica,horas_laboratorio=EXCLUDED.horas_laboratorio,
    horas_computables=EXCLUDED.horas_computables,requisito_texto=EXCLUDED.requisito_texto,activa=EXCLUDED.activa,
    origen='REGISTRO',campos_word='{}'`,[period,course.id,course.plan_id,course.departamento_id,course.codigo,course.nombre,
    course.ciclo,course.creditos,course.teoria,course.practica,course.laboratorio,course.horas,course.requisito,course.activo],tx);
  return readSemesterCourse(period,course.id,tx);
};
