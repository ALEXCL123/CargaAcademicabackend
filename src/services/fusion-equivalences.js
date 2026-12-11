import { rows } from './database.js';

export const fusionKey = codes => [...codes].map(code=>code.trim().toUpperCase()).sort().join('/');

export const fusionRegistry = (period,tx) => rows(`SELECT f.id,f.combinacion clave,f.escuela,
  (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',c.id,'codigo',COALESCE(c.codigo,''),
    'nombre',c.nombre,'nota',c.nota,'asignatura_id',c.asignatura_id::text)) ORDER BY c.orden)
    FROM public.periodo_fusion_curso c WHERE c.combinacion_id=f.id) cursos
  FROM public.periodo_fusion_permitida f WHERE f.periodo_id=$1 AND f.activa
  ORDER BY f.escuela,f.combinacion NULLS LAST,f.id`,[period.id],tx);

export const permittedFusionsForPeriod = async (period,tx) =>
  (await fusionRegistry(period,tx)).filter(item=>item.clave!==null);

export const matchesPermittedFusion = (courses,combinations) => combinations.some(combination =>
  courses.length===combination.cursos.length && courses.every(course=>course.carrera===combination.escuela) &&
  fusionKey(courses.map(course=>course.codigo))===combination.clave);
