import { createHash } from 'node:crypto';
import { atomic, conflict, idOf, invalid, one, periodOf, putRow, rows } from './database.js';
import { listFusions } from './fusion.service.js';
import { fusionSchool } from './permitted-fusion.service.js';
import { fusionRegistry, permittedFusionsForPeriod } from './fusion-equivalences.js';

export const visibleMatter = (alias) => `NOT EXISTS (
  SELECT 1 FROM public.horario_materia_consolidada fusion
  WHERE fusion.periodo_id=${alias}.periodo_id AND fusion.materia_id=${alias}.id)`;

const normalizedGroup = value => {
  const key = String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').trim().toUpperCase();
  return ['UNICO','UNICA','REGULAR'].includes(key) ? '' : key;
};

const classes = (period, career, tx) => rows(`SELECT m.id,m.docente_id,m.asignacion_id,m.fusion_id,
  g.ciclo,g.seccion,g.etiqueta,d.nombre_completo docente,
  ARRAY(SELECT DISTINCT upper(btrim(COALESCE(r.codigo,a.codigo))) FROM public.horario_materia_asignatura x
    JOIN public.horario_asignatura_importada a ON a.id=x.asignatura_importada_id
    LEFT JOIN public.asignatura_semestral r ON r.id=a.asignatura_id AND r.periodo_id=m.periodo_id
    WHERE x.materia_id=m.id AND NULLIF(btrim(COALESCE(r.codigo,a.codigo)),'') IS NOT NULL ORDER BY 1) codigos,
  ARRAY(SELECT oferta_id FROM public.horario_materia_oferta x WHERE x.materia_id=m.id ORDER BY 1) oferta_ids,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('dia',s.dia,'inicio',to_char(s.hora_inicio,'HH24:MI'),
    'fin',to_char(s.hora_fin,'HH24:MI'),'aula',COALESCE(a.codigo,s.aula_referencia))
    ORDER BY s.dia,s.hora_inicio,s.id)
    FROM public.sesion_horario s LEFT JOIN public.ambiente a ON a.id=s.ambiente_id
    WHERE s.materia_importada_id=m.id),'[]'::jsonb) bloques,
  m.origen->>'nombre' nombre
  FROM public.horario_materia m JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
  JOIN public.horario_importacion i ON i.id=m.importacion_id
  LEFT JOIN public.docente d ON d.id=m.docente_id
  WHERE m.periodo_id=$1 AND g.carrera_id=$2 AND i.confirmado AND m.tipo='CLASE'
  ORDER BY g.ciclo,g.seccion,m.id`,[period,career],tx);

const savedFusions = (period, career, tx) => rows(`SELECT f.*,
  COALESCE((SELECT a.codigo FROM public.horario_materia_asignatura x
    JOIN public.horario_asignatura_importada a ON a.id=x.asignatura_importada_id
    WHERE x.materia_id=m.id ORDER BY x.orden LIMIT 1),m.origen->>'codigo') codigo
  FROM public.horario_fusion f JOIN public.horario_materia m ON m.id=f.materia_principal_id
  WHERE f.periodo_id=$1 AND f.carrera_id=$2 ORDER BY f.id`,[period,career],tx);

export const getScheduleFusions = async (periodId, careerId, tx) => {
  const period = await periodOf(periodId,tx);
  const escuelas = await rows('SELECT id,codigo,nombre FROM public.carrera ORDER BY id',[],tx);
  const escuela = careerId ? await fusionSchool(careerId,tx) : escuelas[0];
  const registry = (await fusionRegistry(period,tx)).filter(group=>group.escuela===escuela?.codigo);
  const combinaciones = registry.filter(group=>group.clave!==null);
  const revisiones = (await listFusions(period.id,tx)).filter(fusion=>
    fusion.cursos.some(course=>course.carrera===escuela?.codigo) || !fusion.cursos.length);
  const programadas = escuela ? await savedFusions(period.id,escuela.id,tx) : [];
  const used = new Set(programadas.flatMap(row=>[row.materia_principal_id,...row.materias_consolidadas].map(String)));
  const cursos = escuela ? (await classes(period.id,escuela.id,tx)).filter(course =>
    course.bloques.length && !used.has(String(course.id))) : [];
  return { escuelas,escuela,combinaciones,cursos,programadas,
    pendientes:registry.filter(group=>group.clave===null),
    historicas:revisiones };
};

export const saveScheduleFusion = (periodId, body) => atomic(async tx => {
  const period = await periodOf(periodId,tx,true);
  const school = await fusionSchool(body?.carrera_id,tx);
  const combination = (await permittedFusionsForPeriod(period,tx)).find(item=>item.id===body.combinacion && item.escuela===school.codigo);
  if (!combination) invalid('La combinación solicitada no está vigente en esta escuela y semestre.');
  const scheduled = await classes(period.id,school.id,tx);
  const main = scheduled.find(course=>course.id===idOf(body.materia_principal_id));
  if (!main?.bloques.length) invalid('Selecciona una asignatura con bloques en el horario de esta escuela y semestre.');
  if (main.codigos.length!==1 || !combination.cursos.some(course=>course.codigo===main.codigos[0])) {
    invalid('El curso del horario debe corresponder a un solo código de la combinación seleccionada.');
  }

  const group = normalizedGroup(main.seccion);
  const partners = combination.cursos.filter(course=>course.codigo!==main.codigos[0]);
  const consolidated = partners.flatMap(partner=>{
    const matches = scheduled.filter(course=>normalizedGroup(course.seccion)===group && course.codigos.includes(partner.codigo));
    if (matches.length>1 || matches.some(course=>course.codigos.length!==1)) {
      conflict(partner.codigo+': hay varias programaciones para esta sección o un bloque comparte códigos. Revisa su identificación antes de fusionar.');
    }
    return matches;
  });
  const selected = [main,...consolidated];
  const courses = combination.cursos.map(course=>({...course,principal:course.codigo===main.codigos[0]}));
  const codes = new Set(courses.map(course=>course.codigo));
  const ids = new Set(selected.map(course=>String(course.id)));
  const offers = new Set(selected.flatMap(course=>course.oferta_ids.map(String)));
  const current = await savedFusions(period.id,school.id,tx);
  const occupiedIds = new Set(current.flatMap(row=>[row.materia_principal_id,...row.materias_consolidadas].map(String)));
  const occupied = [...ids].some(id=>occupiedIds.has(id)) ||
    current.some(row=>row.grupo===group && row.cursos.some(course=>codes.has(course.codigo))) ||
    scheduled.some(course=>occupiedIds.has(String(course.id)) && course.oferta_ids.some(id=>offers.has(String(id))));
  if (occupied || selected.some(course=>course.fusion_id)) conflict('Un curso o una oferta de este grupo ya pertenece a otra fusión.');
  const assignmentIds = selected.map(course=>course.asignacion_id).filter(Boolean);
  if (assignmentIds.length && await one(`SELECT 1 FROM public.asignacion_carga WHERE id=ANY($1::bigint[]) AND fusion_id IS NOT NULL`,
    [assignmentIds],tx)) conflict('Una de las ofertas ya está vinculada a una fusión histórica activa.');

  const revision = createHash('sha256').update(JSON.stringify([period.id,school.id,combination.id,combination.cursos,selected])).digest('hex');
  if (consolidated.some(course=>course.bloques.length) && body.confirmacion!==revision) {
    return { confirmacion:revision,principal:main,consolidar:consolidated.filter(course=>course.bloques.length) };
  }
  if (body.confirmacion && body.confirmacion!==revision) conflict('La programación cambió. Revisa la combinación otra vez.');
  const saved = await putRow('horario_fusion',{periodo_id:period.id,carrera_id:school.id,
    materia_principal_id:main.id,combinacion:combination.clave,combinacion_permitida_id:combination.id,
    grupo:group,cursos:JSON.stringify(courses),
    materias_consolidadas:consolidated.map(course=>course.id)},tx);
  return { fusion:saved };
});
