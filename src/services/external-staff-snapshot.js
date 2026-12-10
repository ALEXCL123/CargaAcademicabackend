import { progress } from './schedule.service.js';

export const cleanExternalStaffSnapshot = (snapshot, impact) => {
  const assignments=new Set(impact.asignaciones.map(a=>a.id));
  const profiles=new Set(impact.fichas.map(p=>p.id));
  const blocks=new Set(impact.bloques.map(s=>s.id));
  const cleanAssignment=a=>({...a,jp_ids:(a.jp_ids ?? []).filter(id=>!profiles.has(id))});
  const keepIssue=issue=>issue.docente_id!==impact.docente.id &&
    (!['MINIMO','JP','REDUCCION','REFERENCIA','CODIGO_PERSONAL','EXCESO'].includes(issue.tipo) || !profiles.has(issue.id)) &&
    (!['ASIGNACION','HORARIO_EXCESO'].includes(issue.tipo) || !assignments.has(issue.id));
  for (const view of [snapshot.carga,snapshot.horario].filter(Boolean)) {
    const freed=view.ofertas.filter(o=>assignments.has(o.asignacion_id));
    view.ofertas=view.ofertas.map(o=>assignments.has(o.asignacion_id) ? {...o,asignacion_id:null} : o);
    view.docentes=view.docentes.filter(d=>d.docente_id!==impact.docente.id && !profiles.has(d.id));
    view.asignaciones=view.asignaciones.filter(a=>!assignments.has(a.id)).map(cleanAssignment);
    for (const person of view.docentes) {
      person.asignaciones=person.asignaciones.filter(a=>!assignments.has(a.id)).map(cleanAssignment);
      person.cursos_jp=(person.cursos_jp ?? []).filter(a=>!assignments.has(a.id)).map(cleanAssignment);
    }
    view.pendientes=(view.pendientes ?? []).filter(keepIssue);
    for (const offer of freed) if (!view.pendientes.some(p=>p.tipo==='OFERTA' && p.id===offer.id)) {
      view.pendientes.push({tipo:'OFERTA',id:offer.id,asignatura_id:offer.asignatura_id,motivo:offer.codigo+': falta docente.'});
    }
    view.avisos=(view.avisos ?? []).filter(keepIssue);
    view.periodo.carga_completa=false;
    if (view.sesiones) {
      view.sesiones=view.sesiones.filter(s=>!blocks.has(s.id)).map(s=>({...s,docentes:s.docentes.filter(id=>id!==impact.docente.id)}));
      view.avance=progress(view);
    }
  }
  return snapshot;
};
