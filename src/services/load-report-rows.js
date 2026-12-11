const cycles = ['','I','II','III','IV','V','VI','VII','VIII','IX','X'];
const numeric = (value) => value==null || value==='' || !Number.isFinite(Number(value)) ? null : Number(value);
const sameSubject = (row, subject) => row.asignatura_id!=null && String(row.asignatura_id)===String(subject.id);
const sectionKey = (section) => String(section ?? '').trim().toUpperCase().replace(/^ÚNICO$|^UNICO$/,'');
const baseCode = (name) => /^fusi[oó]n\s+([^/\s]+)/i.exec(name ?? '')?.[1]?.toUpperCase();

export const loadHeadings = ['N.º','Cat.','COD.','Docente','Código asignatura','GRUPO','ASIGNATURA',
  'Cr','T','P','L','N.º HORAS','TOTAL','Escuela profesional'];

const courseRows = (assignment, participation = false) => {
  const { id, fusion_id, fusion_nombre, ofertas, modalidad } = assignment;
  const fused = modalidad==='FUSION' && Boolean(fusion_id);
  const principal = fused && (ofertas.find((offer) => offer.codigo.toUpperCase()===baseCode(fusion_nombre)) || ofertas[0]);
  const reportOffers = principal ? [principal] : ofertas;
  const hours = participation ? null : numeric(modalidad==='REGULAR' ? assignment.horas : fused
    ? assignment.horas_fusion ?? assignment.horas_semanales ?? assignment.horas
    : assignment.horas_semanales ?? assignment.horas ?? reportOffers[0]?.horas);
  if (!reportOffers.length) return [{ id, fusion_id, key:id+'-sin-oferta', nombre:'Asignación sin oferta', horas:hours }];
  const rows = reportOffers.map((offer,index) => ({
    id, fusion_id, modalidad, asignatura_id:offer.asignatura_id, seccion:sectionKey(offer.seccion),
    key:id+'-'+(offer.id ?? index), codigo:offer.codigo,
    grupo:modalidad==='DIRIGIDO' ? 'DIRIGIDO' : cycles[Number(offer.ciclo)] || null,
    nombre:offer.nombre, creditos:numeric(offer.creditos), teoria:numeric(offer.teoria), practica:numeric(offer.practica),
    laboratorio:numeric(offer.laboratorio), horas:hours, escuela:offer.carrera_nombre || offer.carrera,
  }));
  const base = assignment.fusion_programada?.find(course=>course.principal);
  if (base && rows.length) {
    for (const course of assignment.fusion_programada.filter(course=>!course.principal)) {
      rows.push({id,key:id+'-fusion-'+course.codigo,codigo:course.codigo,nombre:course.nombre,
        grupo:'FUSIÓN '+base.codigo,horas:null,creditos:null,escuela:rows[0].escuela,
        fusion_informativa:true,contabiliza:false});
    }
  }
  return rows;
};

const teacherRows = (teacher) => {
  const {id,nombres,apellidos,nombre_completo,categoria,codigo_personal,situacion,tipo,carrera_reporte} = teacher;
  const details = { id,nombre_completo:nombres && apellidos ? nombres+' '+apellidos : nombre_completo || nombres || apellidos,
    categoria,codigo_personal,situacion,tipo,carrera_reporte };
  if (situacion==='SABATICO') return { ...details, filas:[{key:'sabatico',nombre:'AÑO SABÁTICO'}], total:null };
  if (tipo==='JP') return { ...details, total:numeric(teacher.horas_cumplimiento ?? teacher.jornada), filas:[
    ...teacher.actividades.map((a) => ({ key:'actividad-'+a.id, nombre:a.descripcion, horas:numeric(a.horas), escuela:carrera_reporte })),
    ...(teacher.cursos_jp ?? []).flatMap((a) => courseRows(a,true)),
  ] };
  return { ...details, filas:teacher.asignaciones.flatMap((a) => courseRows(a)) };
};

export const reportTeachers = (teachers, authorizedFusions) => {
  const reports = teachers.map(teacherRows);
  const classRows = reports.filter(teacher => teacher.tipo!=='JP').flatMap(teacher => teacher.filas)
    .filter(row => row.asignatura_id!=null && row.modalidad!=='DIRIGIDO');
  const linkedRows = new Map(), replacedRows = new Set();
  for (const fusion of authorizedFusions) {
    const matchingBase = fusion.cursos.filter(course => course.codigo.toUpperCase()===baseCode(fusion.nombre));
    const scheduledMembers = fusion.cursos.filter(course => classRows.some(row => sameSubject(row,course)));
    const base = matchingBase.length===1 ? matchingBase[0] : scheduledMembers.length===1 ? scheduledMembers[0] : null;
    if (!base) continue;
    const baseRows = classRows.filter(row => sameSubject(row,base));
    const basesBySection = Map.groupBy(baseRows, row => row.seccion);
    for (const row of baseRows) {
      row.creditos ??= numeric(base.creditos);
      row.teoria ??= numeric(base.teoria);
      row.practica ??= numeric(base.practica);
      row.laboratorio ??= numeric(base.laboratorio);
      const partners = fusion.cursos.filter(course => course.id!==base.id);
      if (reports.some(teacher=>teacher.filas.some(line=>line.id===row.id && line.fusion_informativa))) continue;
      if (!linkedRows.has(row)) linkedRows.set(row,new Map());
      for (const partner of partners) {
        linkedRows.get(row).set(String(partner.id), {
          key:row.key+'-fusion-'+partner.id, codigo:partner.codigo, nombre:partner.nombre,
          grupo:'FUSIÓN '+base.codigo, horas:null, creditos:null, teoria:numeric(partner.teoria),
          practica:numeric(partner.practica), laboratorio:numeric(partner.laboratorio),
          escuela:partner.carrera_nombre || partner.carrera, fusion_informativa:true, contabiliza:false,
        });
        if (basesBySection.get(row.seccion).length===1) {
          for (const other of classRows.filter(other => other.seccion===row.seccion && sameSubject(other,partner)))
            replacedRows.add(other);
        }
      }
    }
  }
  for (const teacher of reports.filter(teacher => teacher.total===undefined)) {
    const seen = new Set();
    teacher.total = 0;
    teacher.filas = teacher.filas.flatMap((row) => {
      if (replacedRows.has(row) && !linkedRows.has(row)) return [];
      const key = JSON.stringify([row.id,row.fusion_id ?? null]);
      const contabiliza = !seen.has(key) && row.horas!==null;
      if (contabiliza) {
        seen.add(key);
        teacher.total += row.horas;
      }
      return [{...row,contabiliza},...(linkedRows.get(row)?.values() ?? [])];
    });
  }
  return reports;
};
