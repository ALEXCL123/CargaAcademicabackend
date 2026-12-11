import { randomUUID } from 'node:crypto';
import { atomic, conflict, idOf, invalid, notFound, one, periodOf, rows } from './database.js';
import { fusionKey } from './fusion-equivalences.js';

export const fusionSchool = async (id,tx) =>
  await one('SELECT id,codigo,nombre FROM public.carrera WHERE id=$1',[idOf(id)],tx)
  ?? notFound('No se encontró la escuela.');

const activeCombination = async (period,school,id,tx) => await one(`SELECT id,combinacion,cursos
  FROM public.periodo_fusion_permitida WHERE periodo_id=$1 AND escuela=$2 AND id=$3 AND activa`,
  [period,school,idOf(id)],tx) ?? notFound('La combinación ya no está disponible.');

const text = value => typeof value==='string' ? value.trim() : '';
const codeOf = value => text(value).toUpperCase();

export const savePermittedCombination = (periodId,schoolId,body,combinationId) => atomic(async tx => {
  const period=await periodOf(periodId,tx,true);
  const school=await fusionSchool(schoolId,tx);
  const previous=combinationId===undefined ? null : await activeCombination(period.id,school.codigo,combinationId,tx);
  const selected=body?.cursos;
  if (!Array.isArray(selected) || selected.length<2) invalid('Agrega al menos dos cursos distintos.');
  const oldRows=new Map(previous?.cursos.map(course=>[course.id,course]));
  const rowIds=selected.map(course=>course?.id).filter(id=>id!=null);
  if (new Set(rowIds).size!==rowIds.length || rowIds.some(id=>!oldRows.has(id))) invalid('Revisa las filas de esta combinación.');

  const codes=selected.map(course=>codeOf(course?.codigo));
  const ids=selected.flatMap(course=>course?.asignatura_id==null ? [] : [idOf(course.asignatura_id)]);
  const catalog=await rows(`SELECT a.id,upper(btrim(a.codigo)) codigo,a.nombre,p.carrera_id,a.activa
    FROM public.asignatura a JOIN public.plan_estudio p ON p.id=a.plan_id
    WHERE a.id=ANY($1::bigint[]) OR upper(btrim(a.codigo))=ANY($2::text[])`,[ids,codes.filter(Boolean)],tx);
  const byId=new Map(catalog.map(course=>[course.id,course]));
  const byCode=Map.groupBy(catalog,course=>course.codigo);
  const courses=selected.map((course,index)=>{
    const codigo=codes[index], nombre=text(course?.nombre);
    const original=oldRows.get(course?.id);
    const id=original?.id??randomUUID();
    if (codigo.length>40 || codigo.includes('/') || nombre.length>240) {
      invalid('Usa un código individual de hasta 40 caracteres y un nombre de hasta 240.');
    }
    if (course?.asignatura_id!=null) {
      const assigned=byId.get(idOf(course.asignatura_id));
      const unchanged=original?.asignatura_id===assigned?.id && original?.codigo===codigo && original?.nombre===nombre;
      if (!assigned || assigned.carrera_id!==school.id || (!assigned.activa&&!unchanged)) {
        invalid('Selecciona una asignatura de esta escuela o desvincula la fila para editarla.');
      }
      if (!unchanged && (codigo!==assigned.codigo || nombre!==assigned.nombre)) {
        invalid('Para corregir el código o nombre solo en esta combinación, desvincula la ficha del catálogo.');
      }
      return {id,codigo,nombre,asignatura_id:assigned.id};
    }
    if (!codigo || !nombre) {
      if (!original?.nota) invalid('Completa el código y el nombre de cada curso.');
      return {id,codigo,nombre,nota:original.nota};
    }
    const sameCode=byCode.get(codigo)??[];
    if (codigo!==original?.codigo && sameCode.length && !sameCode.some(item=>item.carrera_id===school.id)) {
      invalid(codigo+': el código está registrado únicamente en otra escuela.');
    }
    return {id,codigo,nombre};
  });
  const presentCodes=courses.map(course=>course.codigo).filter(Boolean);
  if (new Set(presentCodes).size!==presentCodes.length) invalid('La combinación contiene códigos de curso repetidos.');
  const key=courses.some(course=>course.nota) ? null : fusionKey(presentCodes);
  if (key && await one(`SELECT 1 FROM public.periodo_fusion_permitida
    WHERE periodo_id=$1 AND escuela=$2 AND combinacion=$3 AND activa AND id IS DISTINCT FROM $4::bigint`,
    [period.id,school.codigo,key,previous?.id??null],tx)) conflict('Ya existe una combinación con esos cursos en este semestre.');

  const params=[period.id,school.codigo,key,JSON.stringify(courses)];
  return previous
    ? one(`UPDATE public.periodo_fusion_permitida SET combinacion=$3,cursos=$4::jsonb
      WHERE periodo_id=$1 AND escuela=$2 AND id=$5 RETURNING id,escuela,combinacion clave,cursos`,[...params,previous.id],tx)
    : one(`INSERT INTO public.periodo_fusion_permitida(periodo_id,escuela,combinacion,cursos)
      VALUES($1,$2,$3,$4::jsonb) RETURNING id,escuela,combinacion clave,cursos`,params,tx);
});

export const removePermittedCombination = (periodId,schoolId,id) => atomic(async tx => {
  const period=await periodOf(periodId,tx,true);
  const school=await fusionSchool(schoolId,tx);
  const previous=await activeCombination(period.id,school.codigo,id,tx);
  await rows('UPDATE public.periodo_fusion_permitida SET activa=false WHERE id=$1',[previous.id],tx);
});
