import { atomic, conflict, idOf, notFound, one, periodOf, rows } from './database.js';

// Compatibilidad de IDs para las FK históricas. Las consultas leen la foto
// archivada en horario_fusion y las altas se realizan por la programación.
export const listFusions = async (periodId,tx) => {
  const period=await periodOf(periodId,tx);
  const archive=await rows(`SELECT fusion_legacy_id id,cursos,detalle_legacy FROM public.horario_fusion
    WHERE periodo_id=$1 AND fusion_legacy_id IS NOT NULL ORDER BY fusion_legacy_id`,[period.id],tx);
  return archive.map(({detalle_legacy,...row})=>({...detalle_legacy,...row}));
};

export const findCombination = async (period,subjects,tx) => {
  const expected=[...subjects].map(String).sort().join('/');
  return (await listFusions(period,tx)).find(row=>
    row.cursos.map(course=>String(course.id)).sort().join('/')===expected);
};

export const removeFusion = (periodId,fusionId) => atomic(async tx=>{
  const period=await periodOf(periodId,tx,true),id=idOf(fusionId);
  if (!await one('SELECT id FROM public.fusion WHERE id=$1 AND periodo_id=$2',[id,period.id],tx)) notFound();
  if (await one(`SELECT 1 FROM public.asignacion_carga WHERE fusion_id=$1
    UNION ALL SELECT 1 FROM public.horario_materia WHERE fusion_id=$1 LIMIT 1`,[id],tx)) {
    conflict('Retira las asignaciones vinculadas antes de eliminar la fusión.');
  }
  await rows('DELETE FROM public.fusion WHERE id=$1',[id],tx);
});
