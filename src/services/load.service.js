import { findCombination, listFusions } from './fusion.service.js';
import { visibleMatter } from './schedule-fusion.service.js';
import { matchesPermittedFusion, permittedFusionsForPeriod } from './fusion-equivalences.js';
import { atomic, conflict, idOf, invalid, localDepartmentId, notFound, one, periodOf, putRow, rows } from './database.js';
import { protectImportedSchedule } from './database.js';
import { directedAssignmentId, listDirectedCourses } from './directed-courses.service.js';
import { contractedLoad, contractedLoadIssue } from './contracted-load.js';

export const getOffers = (period, tx) => rows(`
  SELECT o.id,o.periodo_id,o.grupo_id,o.asignatura_id,g.ciclo,g.seccion,g.turno,
    p.codigo plan,c.id carrera_id,c.codigo carrera,c.nombre carrera_nombre,
    a.codigo,a.nombre,a.creditos, a.horas_teoria AS teoria, a.horas_practica AS practica,
    a.horas_laboratorio AS laboratorio,
    a.horas_computables AS horas,
    ao.asignacion_id
  FROM public.oferta_curso o
  JOIN public.grupo_academico g ON g.id=o.grupo_id
  JOIN public.plan_estudio p ON p.id=g.plan_id
  JOIN public.carrera c ON c.id=p.carrera_id
  JOIN public.asignatura_semestral a ON a.id=o.asignatura_id AND a.periodo_id=o.periodo_id
  LEFT JOIN public.asignacion_oferta ao ON ao.oferta_id=o.id AND ao.rol='DOCENTE'
  WHERE o.periodo_id=$1 ORDER BY c.codigo,g.ciclo,g.seccion,a.codigo,o.id`,[period],tx);

export const externalTeacherCanTeach = (teacher,career) => teacher.carreras_externas.some(id=>String(id)===String(career));

export const getTeachingStaff = async (period, tx, includeExternal = false) => rows(`
  SELECT d.id, d.periodo_id, d.docente_id, d.tipo, d.categoria, d.codigo_personal, d.condicion, d.carrera_reporte_id,
    d.jornada_semanal AS jornada, CASE WHEN d.situacion='ACTIVO' THEN 'DOCENCIA' ELSE d.situacion END AS situacion,
    d.carrera_referencia_id,d.ambas_carreras,
    CASE WHEN d.ambas_carreras THEN ARRAY(SELECT id FROM public.carrera WHERE codigo IN ('EIIB','CPG'))
      ELSE array_remove(ARRAY[d.carrera_referencia_id],NULL) END carreras_externas,
    d.suspendido,d.minimo_lectivo_excepcional,d.regla_minimo_pendiente,d.referencia_sustento,d.horas_referencia,
    d.cargo, d.responsabilidades, d.observaciones, d.resolucion_situacion_id AS documento_id, d.horas_cumplimiento,
    p.nombre_completo,p.documento_identidad AS identificacion, p.nombres,p.apellidos, p.activo,p.departamento_id,dep.nombre AS departamento,
    c.codigo carrera_reporte,cr.codigo AS carrera_referencia, doc.numero documento_numero, doc.tipo documento_tipo
  FROM public.docente_periodo d JOIN public.docente p ON p.id=d.docente_id
  LEFT JOIN public.departamento_academico dep ON dep.id=p.departamento_id
  LEFT JOIN public.carrera c ON c.id=d.carrera_reporte_id
  LEFT JOIN public.carrera cr ON cr.id=COALESCE(d.carrera_referencia_id,d.carrera_reporte_id)
  LEFT JOIN public.documento doc ON doc.id=d.resolucion_situacion_id
  WHERE d.periodo_id=$1 AND (
    (d.tipo<>'EXTERNO' AND (p.departamento_id IS NULL OR p.departamento_id=$2)) OR
    ($3 AND d.tipo='EXTERNO' AND p.departamento_id IS NOT NULL AND p.departamento_id IS DISTINCT FROM $2)
  ) ORDER BY COALESCE(p.apellidos,p.nombre_completo),p.nombres,p.id`,[period,await localDepartmentId(tx),includeExternal],tx);

const getAssignments = (period, tx) => rows(`
  SELECT a.*,(f.detalle_legacy->>'horas_compartidas')::int horas_fusion,f.detalle_legacy->>'nombre' fusion_nombre,
    f.detalle_legacy->>'resolucion_id' documento_id,f.detalle_legacy->>'numero' resolucion,
    (f.detalle_legacy->>'autorizada')::boolean fusion_pdf,(f.detalle_legacy->>'habilitada')::boolean fusion_habilitada,
    COALESCE((SELECT array_agg(j.docente_periodo_id ORDER BY j.docente_periodo_id)
      FROM public.asignacion_jp j WHERE j.asignacion_id=a.id),ARRAY[]::bigint[]) jp_ids,
    (SELECT count(*)::int FROM public.sesion_horario s WHERE s.asignacion_id=a.id) sesiones,
    (SELECT COALESCE(sum(extract(epoch FROM (s.hora_fin-s.hora_inicio))/3600),0)::float8
      FROM public.sesion_horario s WHERE s.asignacion_id=a.id AND s.tipo='CLASE') horas_programadas
  FROM public.asignacion_carga a LEFT JOIN public.horario_fusion f ON f.fusion_legacy_id=a.fusion_id
  WHERE a.periodo_id=$1 AND a.rol='DOCENTE' ORDER BY a.id`,[period],tx);

export const summarizeTeacher = (teacher, assignments, activities) => {
  const jp = teacher.tipo === 'JP';
  const total = assignments.reduce((sum, item) => sum + item.horas, 0);
  const contract = contractedLoad(teacher, total);
  const minimum = !jp && teacher.tipo!=='EXTERNO' && (contract || teacher.jornada!=null) && teacher.activo && (teacher.situacion === 'DOCENCIA' || total > 0)
    ? (contract?.minimo ?? (teacher.minimo_lectivo_excepcional != null && Number(teacher.minimo_lectivo_excepcional)<=Number(teacher.jornada)/2 && teacher.documento_id && !teacher.regla_minimo_pendiente
      ? Number(teacher.minimo_lectivo_excepcional) : Number(teacher.jornada) / 2)) : null;
  const directed = assignments.filter((item) => item.modalidad==='DIRIGIDO').reduce((sum,item) => sum + item.horas,0);
  return {
    ...teacher, ...(contract && { maximo: contract.maximo, estado_carga: contract.estado_carga, horas_disponibles: contract.horas_disponibles }),
    asignaciones: assignments, actividades: activities,
    horas_asignadas: total, horas_regulares:total-directed, horas_dirigidas:directed, minimo: minimum,
    excedente: minimum === null ? null : Math.max(0,total-minimum),
    faltantes: minimum === null ? null : Math.max(0,minimum-total),
    horas_actividades: activities.reduce((sum, item) => sum + Number(item.horas),0),
  };
};

export const teacherHourIssues = (personal) => ({
  pendientes:[
    ...personal.filter((d) => d.horas_referencia!=null && Number(d.horas_referencia)!==d.horas_asignadas && d.tipo!=='JP').map((d) => ({ tipo:'REFERENCIA',id:d.id,docente_id:d.docente_id,motivo:d.nombre_completo+': '+d.horas_referencia+' h de referencia y '+d.horas_asignadas+' h calculadas.' })),
    ...personal.filter((d) => d.faltantes > 0).map((d) => ({ tipo: 'MINIMO', id: d.id, docente_id:d.docente_id, motivo: `${d.nombre_completo}: faltan ${d.faltantes} h para el mínimo${d.tipo==='CONTRATADO' ? ' contratado' : ''}.` })),
  ],
  avisos:personal.flatMap((d) => {
    const limit = d.maximo ?? d.jornada;
    if (limit == null || d.horas_asignadas <= Number(limit)) return [];
    const excess = d.horas_asignadas - Number(limit);
    const limitName = d.tipo==='CONTRATADO' ? 'del máximo contratado' : 'de la jornada';
    return [{ tipo:'EXCESO', id:d.id, docente_id:d.docente_id, motivo:`${d.nombre_completo}: ${excess} h por encima ${limitName}.` }];
  }),
});

export const getLoad = async (periodId, tx, { includeExternal = false, includeProvisional = false } = {}) => {
  const period = await periodOf(periodId,tx);
  if (!period.horario_importado && period.encabezado?.carga) return period.encabezado.carga;
  let wordOffersByAssignment=new Map();
  let [ofertas, docentes, raw, actividades, grupos, dirigidos] = await Promise.all([
    getOffers(period.id,tx), getTeachingStaff(period.id,tx,includeExternal), getAssignments(period.id,tx),
    rows(`SELECT id, docente_periodo_id, descripcion_actividad AS descripcion, horas_semanales AS horas, observaciones
      FROM public.asignacion_carga WHERE periodo_id=$1 AND modalidad='ACTIVIDAD_JP' ORDER BY id`,[period.id],tx),
    rows(`SELECT g.*,p.codigo plan,c.codigo carrera,c.id carrera_id,c.nombre carrera_nombre
      FROM public.grupo_academico g JOIN public.plan_estudio p ON p.id=g.plan_id JOIN public.carrera c ON c.id=p.carrera_id
      WHERE g.periodo_id=$1 ORDER BY c.codigo,g.ciclo,g.seccion`,[period.id],tx),
    listDirectedCourses(period.id,tx),
  ]);
  if(period.horario_importado){
    const linked=await rows(`SELECT DISTINCT m.asignacion_id,x.oferta_id,f.cursos fusion_programada FROM public.horario_materia m
      LEFT JOIN public.horario_fusion f ON f.materia_principal_id=m.id
      LEFT JOIN public.horario_materia_oferta x ON x.materia_id=m.id
      WHERE m.periodo_id=$1 AND m.asignacion_id IS NOT NULL AND ${visibleMatter('m')}`,[period.id],tx);
    const assignmentIds=new Set(linked.filter(item=>item.asignacion_id!=null).map(item=>String(item.asignacion_id)));
    const offerAssignments=new Map(linked.filter(item=>item.oferta_id!=null).map(item=>[String(item.oferta_id),String(item.asignacion_id)]));
    const contractedProfiles=new Set(docentes.filter(d=>d.tipo==='CONTRATADO').map(d=>d.id));
    const wordOfferIds=new Set((await rows(`SELECT x.oferta_id FROM public.horario_materia_oferta x
      JOIN public.horario_materia m ON m.id=x.materia_id WHERE m.periodo_id=$1`,[period.id],tx)).map(x=>String(x.oferta_id)));
    const representedAssignments=new Set(ofertas.filter(o=>wordOfferIds.has(String(o.id))).map(o=>o.asignacion_id));
    const priorIds=new Set(raw.filter(a=>contractedProfiles.has(a.docente_periodo_id) &&
      !representedAssignments.has(a.id) && a.modalidad!=='ACTIVIDAD_JP').map(a=>a.id));
    const consolidations=new Map(linked.filter(item=>item.fusion_programada).map(item=>[item.asignacion_id,item.fusion_programada]));
    raw=raw.filter(item=>assignmentIds.has(String(item.id))||priorIds.has(item.id))
      .map(item=>({...item,fusion_programada:consolidations.get(item.id)}));
    ofertas=ofertas.filter(offer=>offerAssignments.has(String(offer.id))||priorIds.has(offer.asignacion_id))
      .map(item=>({...item,asignacion_id:offerAssignments.get(String(item.id))??item.asignacion_id}));

    const provisional=includeProvisional&&!period.carga_generada_en;
    const source=provisional?`SELECT m.id materia_importada_id,m.periodo_id,m.docente_id,dp.id docente_periodo_id,
      COALESCE((f.detalle_legacy->>'horas_compartidas')::numeric,m.horas_academicas) horas_semanales,
      m.horas_academicas horas_programadas
      FROM public.horario_materia m
      JOIN public.docente_periodo dp ON dp.periodo_id=m.periodo_id AND dp.docente_id=m.docente_id
      JOIN public.horario_importacion i ON i.id=m.importacion_id AND i.confirmado
      LEFT JOIN public.horario_fusion f ON f.fusion_legacy_id=m.fusion_id AND f.periodo_id=m.periodo_id
      WHERE m.periodo_id=$1 AND m.asignacion_id IS NULL`:'SELECT * FROM public.carga_horario_generada WHERE periodo_id=$1';
    const generated=await rows(`WITH carga AS (${source}) SELECT c.*,m.modalidad,m.origen,m.horas_academicas,f.cursos fusion_programada,
      g.ciclo grupo_ciclo,g.seccion,g.etiqueta grupo_etiqueta,g.grupo_academico_id,g.malla_referencia,
      cr.id carrera_id,cr.codigo carrera,cr.nombre carrera_nombre,
      COALESCE((SELECT json_agg(json_build_object('id',ai.id,'asignatura_id',ai.asignatura_id,'codigo',COALESCE(r.codigo,ai.codigo),
        'nombre',COALESCE(r.nombre,ai.nombre),'ciclo',COALESCE(r.ciclo,ai.ciclo),
        'creditos',CASE WHEN r.id IS NULL THEN ai.creditos ELSE r.creditos END,
        'teoria',CASE WHEN r.id IS NULL THEN ai.horas_teoria ELSE r.horas_teoria END,
        'practica',CASE WHEN r.id IS NULL THEN ai.horas_practica ELSE r.horas_practica END,
        'laboratorio',CASE WHEN r.id IS NULL THEN ai.horas_laboratorio ELSE r.horas_laboratorio END) ORDER BY x.orden)
        FROM public.horario_materia_asignatura x JOIN public.horario_asignatura_importada ai ON ai.id=x.asignatura_importada_id
        LEFT JOIN public.asignatura_semestral r ON r.id=ai.asignatura_id AND r.periodo_id=ai.periodo_id
        WHERE x.materia_id=m.id),'[]'::json) asignaturas
      FROM carga c
      JOIN public.horario_materia m ON m.id=c.materia_importada_id
      JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
      JOIN public.carrera cr ON cr.id=g.carrera_id
      LEFT JOIN public.horario_fusion f ON f.materia_principal_id=m.id
      WHERE c.periodo_id=$1 AND m.tipo='CLASE' AND ${visibleMatter('m')} ORDER BY c.materia_importada_id`,[period.id],tx);
    for(const item of generated){
      const id='WORD-'+item.materia_importada_id;
      const subjects=Array.isArray(item.asignaturas)?item.asignaturas:[];
      const subjectOffers=subjects.map((subject,index)=>({id:id+'-'+subject.id,asignatura_id:subject.asignatura_id,
        codigo:subject.codigo??'',nombre:subject.nombre,creditos:subject.creditos,teoria:subject.teoria,
        practica:subject.practica,laboratorio:subject.laboratorio,horas:Number(item.horas_semanales),
        ciclo:subject.ciclo??item.grupo_ciclo,seccion:item.seccion??'',turno:null,plan:item.malla_referencia??'',
        carrera_id:item.carrera_id,carrera:item.carrera,carrera_nombre:item.carrera_nombre,grupo_id:item.grupo_academico_id,
        importado:true,orden:index+1}));
      const shared=Boolean(item.origen.codigos_compartidos||item.origen.electivo_compartido);
      const offers=shared&&subjectOffers.length>1?[{
        ...subjectOffers[0],codigo:subjectOffers.map(offer=>offer.codigo).join(' / '),nombre:item.origen.nombre,asignatura_id:null,
        ...Object.fromEntries(['creditos','teoria','practica','laboratorio'].map(key=>
          [key,subjectOffers.every(offer=>offer[key]===subjectOffers[0][key])?subjectOffers[0][key]:null])),
      }]:subjectOffers;
      const fusion=!shared&&item.modalidad==='FUSION'&&offers.length>1;
      const fusionAnchor=fusion?offers[1]?.codigo??offers[0].codigo:null;
      const assignment={...item,id,docente_periodo_id:item.docente_periodo_id,docente_id:item.docente_id,jp_ids:[],
        modalidad:shared?'REGULAR':item.modalidad,horas_semanales:Number(item.horas_semanales),horas:Number(item.horas_semanales),
        fusion_id:fusion?id:null,fusion_nombre:fusion?'FUSION '+fusionAnchor:null,
        horas_fusion:fusion?Number(item.horas_semanales):null,fusion_habilitada:fusion,fusion_pdf:fusion,
        observaciones:provisional?null:'Carga generada desde el horario Word finalizado',ofertas};
      raw.push(assignment);
      wordOffersByAssignment.set(id,offers);
    }
  }
  for(const item of dirigidos){
    const id=directedAssignmentId(item.id);
    raw.push({id,docente_periodo_id:item.docente_periodo_id,docente_id:item.docente_id,modalidad:'DIRIGIDO',
      horas_semanales:item.horas,horas_programadas:0,jp_ids:[],fusion_id:null});
    wordOffersByAssignment.set(id,[{...item,id:id+'-curso',seccion:''}]);
  }
  const ofertasPorAsignacion = Map.groupBy(ofertas, (offer) => offer.asignacion_id);
  const staffIds = new Set(docentes.map((teacher) => teacher.id));
  const asignaciones = raw.filter((assignment) => staffIds.has(assignment.docente_periodo_id)).map((assignment) => {
    const offers = wordOffersByAssignment.get(assignment.id) || ofertasPorAsignacion.get(assignment.id) || [];
    return {
      ...assignment, ofertas: offers, jp_ids: assignment.jp_ids ?? [],
      horas: assignment.modalidad==='REGULAR' ? (offers[0]?.horas ?? assignment.horas_semanales ?? null)
        : assignment.modalidad==='FUSION' ? (assignment.horas_fusion ?? assignment.horas_semanales ?? 0)
          : (assignment.horas_semanales ?? offers[0]?.horas ?? 0),
    };
  });
  const porDocente = Map.groupBy(asignaciones, (a) => a.docente_periodo_id);
  const actividadesPorDocente = Map.groupBy(actividades, (a) => a.docente_periodo_id);
  const personal = docentes.map((d) => ({
    ...summarizeTeacher(d, porDocente.get(d.id) || [], actividadesPorDocente.get(d.id) || []),
    cursos_jp: d.tipo==='JP' ? asignaciones.filter((a) => a.jp_ids.includes(d.id)) : [],
  }));
  const hours = teacherHourIssues(personal);
  const pendientes = [
    ...ofertas.filter((o) => !o.asignacion_id).map((o) => ({ tipo: 'OFERTA', id: o.id, asignatura_id:o.asignatura_id, motivo: `${o.codigo} · ${o.nombre} · ${o.carrera} ${o.ciclo} ${o.seccion}: falta docente.` })),
    ...personal.filter((d) => d.regla_minimo_pendiente && d.situacion==='DOCENCIA').map((d) => ({ tipo:'REDUCCION',id:d.id,docente_id:d.docente_id,motivo:d.nombre_completo+': reducción de horas pendiente de precisar.' })),
    ...hours.pendientes,
    ...personal.filter((d) => d.tipo === 'JP' && d.situacion === 'DOCENCIA' && d.horas_cumplimiento === null)
      .map((d) => ({ tipo: 'JP', id: d.id, docente_id:d.docente_id, motivo: `${d.nombre_completo}: registra las horas de cumplimiento de JP.` })),
    ...asignaciones.filter((a) => a.modalidad === 'FUSION' ? a.ofertas.length < 2 || !a.fusion_habilitada || !a.fusion_pdf : a.ofertas.length !== 1)
      .map((a) => ({ tipo: 'ASIGNACION', id: a.id, motivo: 'Revisa la composición de la asignación y su sustento.' })),
  ];
  const fusions = await listFusions(period.id,tx);
  for (const f of fusions.filter((item) => !item.autorizada)) pendientes.push({ tipo:'FUSION',id:f.id,motivo:f.nombre+': falta sustento o habilitación.' });
  for (const o of ofertas.filter((item) => !item.horas)) pendientes.push({ tipo:'HORAS',id:o.id,asignatura_id:o.asignatura_id,motivo:o.codigo+': faltan horas computables.' });
  const { avisos } = hours;
  for (const a of asignaciones.filter((item) => item.modalidad==='REGULAR' && item.horas!=null && item.horas_programadas>item.horas)) {
    avisos.push({tipo:'HORARIO_EXCESO',id:a.id,motivo:a.ofertas.map((o) => o.codigo).join(' / ')+': '+a.horas_programadas+
      ' h programadas y '+a.horas+' h de malla. Revisa las sesiones guardadas.'});
  }
  for (const d of personal.filter((item) => !item.codigo_personal && (item.categoria || item.condicion))) {
    avisos.push({tipo:'CODIGO_PERSONAL',id:d.id,docente_id:d.docente_id,motivo:d.nombre_completo+
      ': verifica la categoría y registra el código de personal en campos separados.'});
  }
  const incomplete = await rows(`SELECT a.id,a.codigo,p.codigo AS plan FROM public.asignatura_semestral a JOIN public.plan_estudio p ON p.id=a.plan_id
    WHERE a.periodo_id=$1 AND a.activa AND (a.horas_computables IS NULL OR a.ciclo IS NULL)
    AND (p.activo OR EXISTS (SELECT 1 FROM public.grupo_academico g WHERE g.periodo_id=$1 AND g.plan_id=p.id))
    AND NOT EXISTS (SELECT 1 FROM public.oferta_curso o WHERE o.periodo_id=$1 AND o.asignatura_id=a.id)
    ORDER BY p.codigo,a.codigo`,[period.id],tx);
  for (const a of incomplete) avisos.push({ tipo:'HORAS',id:a.id,asignatura_id:a.id,motivo:a.codigo+' · '+a.plan+': revisa el ciclo y las horas computables de la malla.' });
  const { encabezado: _snapshot, ...publicPeriod } = period;
  return { periodo: publicPeriod,flujo_horario:{activo:Boolean(period.horario_importado),estado:period.horario_estado??'BORRADOR',
    carga_generada:Boolean(period.carga_generada_en)}, ofertas, grupos, docentes: personal, asignaciones, pendientes, avisos };
};

const getAssignment = async (id, period, tx, external) => {
  const assignment = await one(`SELECT a.* FROM public.asignacion_carga a
    JOIN public.docente_periodo d ON d.id=a.docente_periodo_id
    WHERE a.id=$1 AND a.periodo_id=$2 AND a.rol='DOCENTE' AND (d.tipo='EXTERNO')=$3`,[idOf(id),period,external],tx);
  return assignment || notFound('No se encontró la asignación.');
};

const resolveSessions = async (assignment, body, tx) => {
  const result = await one('SELECT count(*)::int total FROM public.sesion_horario WHERE asignacion_id=$1',[assignment.id],tx);
  if (!result.total) return;
  if (body?.retirar_sesiones !== true) conflict(`La asignación tiene ${result.total} sesiones. Confirma su retiro para continuar.`);
  await rows('DELETE FROM public.sesion_horario WHERE asignacion_id=$1',[assignment.id],tx);
};

const validatedIds = (value, max) => {
  if (!Array.isArray(value) || value.length > max) invalid('Revisa la lista de registros seleccionados.');
  const ids = value.map(idOf);
  if (new Set(ids).size !== ids.length) invalid('No repitas registros en la selección.');
  return ids;
};

const validateAssignment = async (period, body, id, tx, external) => {
  const modalidad = body?.modalidad;
  if (!['REGULAR','DIRIGIDO','FUSION'].includes(modalidad)) invalid('Selecciona una modalidad válida.');
  const docente = idOf(body.docente_periodo_id);
  const offerIds = validatedIds(body.oferta_ids, 20);
  const jpIds = validatedIds(body.jp_ids ?? [], 20);
  if (modalidad === 'FUSION' ? offerIds.length < 2 : offerIds.length !== 1) {
    invalid('Selecciona una oferta para una carga regular o dirigida, y dos o más para una fusión.');
  }
  const staff = await getTeachingStaff(period,tx,external);
  const teacher = staff.find((d) => d.id === docente);
  if (teacher?.suspendido) invalid('El docente está suspendido en este semestre. Reactívalo antes de asignar una clase.');
  if (!teacher?.activo || teacher.situacion !== 'DOCENCIA' || teacher.tipo === 'JP') invalid('Selecciona un docente activo con docencia en este período.');
  if (external && (teacher.tipo!=='EXTERNO' || modalidad!=='REGULAR' || jpIds.length)) {
    invalid('Selecciona un docente externo del semestre y una clase regular.');
  }
  if (jpIds.some((jp) => !staff.some((d) => d.id === jp && d.activo && d.tipo === 'JP' && d.situacion === 'DOCENCIA'))) {
    invalid('Selecciona jefes de práctica activos con docencia del período.');
  }
  const offers = (await getOffers(period,tx)).filter((o) => offerIds.includes(o.id));
  if (offers.length !== offerIds.length) invalid('Selecciona ofertas válidas del mismo período.');
  if (external && offers.some(o=>!externalTeacherCanTeach(teacher,o.carrera_id))) {
    invalid('La asignatura y el grupo deben pertenecer a una carrera habilitada para el docente este semestre.');
  }
  if (offers.some((o) => o.asignacion_id && o.asignacion_id !== id)) conflict('Una de las ofertas ya tiene asignación.');
  const hoursAssigned=modalidad==='REGULAR' ? offers[0].horas
    : modalidad==='DIRIGIDO' ? Number(body.horas_asignadas ?? offers[0]?.horas) : null;
  if (modalidad==='REGULAR' && !hoursAssigned) invalid('Completa las horas de la malla antes de guardar la asignación regular.');
  if (modalidad!=='FUSION' && (!Number.isInteger(hoursAssigned) || hoursAssigned<1 || hoursAssigned>90)) {
    invalid('Indica entre 1 y 90 horas computables para la asignación, en horas completas.');
  }
  let fusion = null;
  let authorized = null;
  if (modalidad === 'FUSION') {
    if (!matchesPermittedFusion(offers,await permittedFusionsForPeriod(await periodOf(period,tx),tx))) invalid('La combinación no figura en el cuadro de equivalencias de esta escuela.');
    authorized = await findCombination(period,offers.map((o) => o.asignatura_id),tx);
    if (body.fusion_id && String(body.fusion_id)!==authorized?.id) invalid('Las ofertas no corresponden a la combinación seleccionada.');
    if (authorized && !authorized.habilitada) invalid('Autoriza primero la combinación en Resoluciones y fusiones.');
    if (!authorized) invalid('Guarda la combinación desde Fusiones con su curso del horario.');
    const documento = authorized.resolucion_id;
    if (new Set(offers.map((o) => o.asignatura_id)).size!==offers.length) invalid('Selecciona cursos distintos.');
    const hours = Number(authorized.horas_compartidas);
    if (!Number.isInteger(hours) || hours <= 0) invalid('La fusión requiere un total positivo de horas completas.');
    fusion = { periodo_id: period, resolucion_id: documento, horas_compartidas: hours,
      nombre: 'Fusión ' + offers.map((offer) => offer.codigo).join(' / ').slice(0, 100), habilitada: true };
  }
  if (body.observaciones != null && (typeof body.observaciones !== 'string' || body.observaciones.length > 2000)) invalid('Revisa las observaciones.');
  return { docente, teacher, modalidad, offers, offerIds, jpIds, fusion, authorized, hoursAssigned, observaciones: body.observaciones?.trim() || null };
};

export const saveAssignmentForPeriod = async (period, body, id, tx, { external = false, fromImported = false } = {}) => {
  if(!fromImported){
    if(body?.modalidad!=='ACTIVIDAD_JP')await protectImportedSchedule(period.id,tx);
    if(!period.horario_importado||period.horario_estado!=='FINALIZADO')conflict('Las actividades de JP se registran de forma manual después de finalizar el horario.');
  }
  const old = id && await getAssignment(id,period.id,tx,external);
  const data = await validateAssignment(period.id,body,old?.id,tx,external);
  if (old) {
    const previous = await one(`SELECT
      ARRAY(SELECT oferta_id FROM public.asignacion_oferta WHERE asignacion_id=$1 ORDER BY oferta_id) ofertas,
      ARRAY(SELECT docente_periodo_id FROM public.asignacion_jp WHERE asignacion_id=$1 ORDER BY docente_periodo_id) jp`,[old.id],tx);
    const sameIds = (a,b) => a.length === b.length && a.every((x) => b.includes(x));
    const changed = old.docente_periodo_id !== data.docente || old.modalidad !== data.modalidad ||
      !sameIds(previous.ofertas,data.offerIds) || !sameIds(previous.jp,data.jpIds) ||
      Number(old.horas_semanales)!==(data.fusion?.horas_compartidas ?? data.hoursAssigned);
    if (changed) await resolveSessions(old,body,tx);
    await rows('DELETE FROM public.asignacion_oferta WHERE asignacion_id=$1',[old.id],tx);
    await rows('DELETE FROM public.asignacion_jp WHERE asignacion_id=$1',[old.id],tx);

  }
  const fusion = data.authorized;
  const assignment = await putRow('asignacion_carga',{
    periodo_id: period.id, docente_periodo_id: data.docente, docente_id: data.teacher.docente_id,
    rol: 'DOCENTE', modalidad: data.modalidad, horas_semanales: data.fusion?.horas_compartidas ?? data.hoursAssigned,
    fusion_id: fusion?.id ?? null, observaciones: data.observaciones,
  },tx,old?.id);

  for (const offer of data.offers) {
    await rows("INSERT INTO public.asignacion_oferta (asignacion_id,oferta_id,periodo_id,rol) VALUES($1,$2,$3,'DOCENTE')",
      [assignment.id,offer.id,period.id],tx);
  }
  for (const jp of data.jpIds) await rows('INSERT INTO public.asignacion_jp (asignacion_id,docente_periodo_id,periodo_id) VALUES($1,$2,$3)',[assignment.id,jp,period.id],tx);
  await rows('UPDATE public.periodo_academico SET carga_completa=false WHERE id=$1',[period.id],tx);
  return assignment;
};

export const saveAssignment = (periodId, body, id, options) => atomic(async (tx) =>
  saveAssignmentForPeriod(await periodOf(periodId,tx,true),body,id,tx,options));

export const removeAssignment = (periodId, id, body, { external = false } = {}) => atomic(async (tx) => {
  const period = await periodOf(periodId,tx,true);
  const old = await getAssignment(id,period.id,tx,external);
  if(old.modalidad!=='ACTIVIDAD_JP'||!period.horario_importado||period.horario_estado!=='FINALIZADO')await protectImportedSchedule(periodId,tx);
  await resolveSessions(old,body,tx);
  await rows('DELETE FROM public.asignacion_carga WHERE id=$1',[old.id],tx);

  await rows('UPDATE public.periodo_academico SET carga_completa=false WHERE id=$1',[period.id],tx);
});

export const validateCompletedContractedLoads = async (periodId, tx) => {
  const { docentes } = await getLoad(periodId, tx);
  const issue = docentes.map(d => contractedLoadIssue(d, d.horas_asignadas)).find(Boolean);
  if (issue) conflict(issue);
};

export const completeLoad = (periodId) => atomic(async (tx) => {
  const period=await periodOf(periodId,tx,true);
  if(!period.horario_importado||period.horario_estado!=='FINALIZADO'||!period.carga_generada_en)conflict('Primero finaliza el horario Word y genera la carga académica.');
  await validateCompletedContractedLoads(period.id,tx);
  return one('UPDATE public.periodo_academico SET carga_completa=true WHERE id=$1 RETURNING *',[period.id],tx);
});

