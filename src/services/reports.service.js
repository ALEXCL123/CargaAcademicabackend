import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { visibleMatter } from './schedule-fusion.service.js';
import { parseWordSchedule } from './word-schedule.parser.js';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import db from '../config/db.js';
import { conflict, idOf, invalid, notFound, one, periodOf, rows } from './database.js';
import { loadHeadings as headings, reportTeachers } from './load-report-rows.js';
import { getLoad } from './load.service.js';
import { listFusions } from './fusion.service.js';
import { getSchedule } from './schedule.service.js';
import { validatePdf } from './documents.service.js';
import { integerCredits } from '../utils/credits.js';

const institution = (period, tx) => period.encabezado?.institucion
  ?? one('SELECT * FROM public.configuracion WHERE id=1',[],tx);
const readSnapshot = (operation) => db.transaction({ isolationLevel:'REPEATABLE READ', readOnly:true },operation);

const sheets = [
  ['Docentes ordinarios', (d) => d.tipo === 'NOMBRADO'],
  ['Educación Inicial', (d) => d.tipo !== 'NOMBRADO' && d.carrera_reporte === 'EIIB'],
  ['Ciencia Política', (d) => d.tipo !== 'NOMBRADO' && d.carrera_reporte === 'CPG'],
];
// El cuadro original usa márgenes, anchos de combinación y alturas distintos por hoja.
const loadLayouts = {
  'Docentes ordinarios': { offset:0, first:1, last:14, merged:4, fonts:[20,20,20,20], heights:[32.25,29.25,25.5,38.25] },
  'Educación Inicial': { offset:2, first:2, last:15, merged:4, fonts:[14,14,14,14], heights:[26.25,21.75,24,27.75] },
  'Ciencia Política': { offset:1, first:1, last:15, merged:2, fonts:[16,16,14,14], heights:[27,21.75,24.75,24.75] },
};
const loadTitleLines = ({nombre}, {institucion,periodo}) => {
  const university=institucion.universidad.trim().toLocaleUpperCase('es');
  const faculty=institucion.facultad.trim().replace(/^facultad\s+de\s+/iu,'');
  const department=institucion.departamento.trim().replace(/^departamento(?:\s+académico)?\s+de\s+/iu,'');
  const institutionLine=`FACULTAD DE ${faculty} - DEPARTAMENTO DE ${department}`.toLocaleUpperCase('es');
  const term=`${periodo.anio}-${['0','I','II'][Number(periodo.semestre)]}`;
  if (nombre==='Docentes ordinarios') return [institutionLine,institutionLine,`CARGA ACADÉMICA SEMESTRE ACADÉMICO ${term}`,
    'DOCENTES ORDINARIOS DE LA FACULTAD DE EDUCACION CIENCIAS SOCIALES'];
  if (nombre==='Educación Inicial') return [university,institutionLine,
    'PROPUESTA DE LA CARGA ACADEMICA DE DOCENTES DE LA ESCUELA PROFESIONAL DE EDUCACION INICIAL INTERCULTURAL BILINGÜE PRIMERA Y SEGUNDA INFANCIA',
    `SEMESTRE ACADÉMICO ${term}`];
  return [university,institutionLine,'PROPUESTA DE LA CARGA ACADEMICA DE DOCENTES ESCUELA PROFESIONAL DE CIENCIA POLITICA Y GOBERNABILIDAD',
    `CARGA ACADÉMICA SEMESTRE ${term}`];
};
const writeLoadTitles = (tab,sheet,report,layout) => {
  loadTitleLines(sheet,report).forEach((title,index) => {
    const number=index+1;
    const merged=number<=layout.merged;
    const row=tab.getRow(number);
    row.height=layout.heights[index];
    if (merged) tab.mergeCells(number,layout.first,number,layout.last);
    else for (let col=layout.first; col<=layout.last; col+=1) {
      row.getCell(col).alignment={horizontal:'centerContinuous',vertical:'middle'};
    }
    const cell=row.getCell(layout.first);
    if (merged) cell.alignment={horizontal:'center',vertical:'middle',wrapText:true};
    cell.font={name:index<2 ? 'Arial' : 'Arial Narrow',size:layout.fonts[index],bold:true};
    cell.value=title;
  });
};
export const loadReport = (periodId) => readSnapshot(async (tx) => {
  const period = await periodOf(periodId,tx);
  if(period.horario_importado&&(!period.carga_generada_en||period.horario_estado!=='FINALIZADO'))
    conflict('El cuadro de carga se habilita después de finalizar el horario y generar la carga.');
  const load = await getLoad(period.id,tx);
  const info = await institution(period,tx);
  const included = load.docentes.filter((d) => d.situacion==='SABATICO' || d.asignaciones.length || d.actividades.length || d.cursos_jp?.length);
  const teachers = reportTeachers(included, (await listFusions(period.id,tx)).filter(fusion => fusion.autorizada && fusion.verificada));
  const missing = teachers.filter((d) => d.filas.length && d.tipo !== 'NOMBRADO' && !d.carrera_reporte);
  return { encabezados:headings, institucion: info, periodo: load.periodo, sin_carrera: missing.map((d) => d.nombre_completo),
    hojas: sheets.map(([nombre,filter]) => ({ nombre, docentes: teachers.filter((teacher) => teacher.filas.length && filter(teacher)) })) };
});

export const exportLoad = async (periodId) => {
  const report = await loadReport(periodId);
  if (report.sin_carrera.length) invalid('Selecciona la carrera de reporte para todos los contratados y JP antes de exportar.');
  const pending=report.hojas.flatMap(sheet=>sheet.docentes.flatMap(teacher=>teacher.filas)).filter(row=>{
    if(row.creditos==null||row.creditos==='')return false;
    try { integerCredits(row.creditos); return false; } catch { return true; }
  });
  if (pending.length) invalid('Corrige los créditos decimales en Asignaturas y mallas antes de exportar: '
    +[...new Set(pending.map(row=>row.codigo+' ('+row.creditos+')'))].join(', '));
  const book = new ExcelJS.Workbook();
  book.creator = 'Sistema de Carga Académica';
  book.calcProperties.fullCalcOnLoad = true;
  for (const sheet of report.hojas) {
    const layout=loadLayouts[sheet.nombre];
    const { offset }=layout;
    const tab = book.addWorksheet(sheet.nombre, {
      views: [{ state:'frozen', ySplit:5 }],
      pageSetup: { orientation:'landscape', fitToPage:true, fitToWidth:1, fitToHeight:0, printTitlesRow:'1:5' },
    });
    const margin=Array(offset).fill(3);
    tab.columns = [...margin,6,15,8,29,15,15,38,7,5,5,5,12,9,28].map((width) => ({ width }));
    writeLoadTitles(tab,sheet,report,layout);
    const addRow=(values) => tab.addRow([...margin.map(() => null),...values]);
    const headingsRow = addRow(headings);
    headingsRow.eachCell((cell) => {
      cell.fill = { type:'pattern', pattern:'solid', fgColor:{argb:'FF79D5E2'} };
      cell.font = { bold:true, color:{argb:'FF173B43'} };
      cell.alignment = { wrapText:true, vertical:'middle' };
    });
    headingsRow.height = 30;
    sheet.docentes.forEach((d,i) => {
      const start = tab.rowCount+1;
      const hoursColumn=tab.getColumn(offset+12).letter;
      const sources = d.filas.flatMap((r,j) => r.contabiliza ? [hoursColumn+(start+j)] : []);
      const total = sources.length && sources.length<=255 ? { formula:'SUM('+sources.join(',')+')',result:d.total } : d.total;
      d.filas.forEach((entry,j) => {
        const { codigo,grupo,nombre,creditos,teoria,practica,laboratorio,horas,escuela } = entry;
        const sabbatical = d.situacion==='SABATICO';
        const row = addRow([j===0 ? i+1 : null,j===0 ? d.categoria : null,j===0 ? d.codigo_personal : null,j===0 ? d.nombre_completo : null,
          sabbatical ? nombre : codigo,grupo,sabbatical ? null : nombre,creditos,teoria,practica,laboratorio,horas,j===0 ? total : null,
          escuela]);
        if (creditos!==null && creditos!==undefined) row.getCell(offset+8).numFmt = '0';
        row.eachCell({includeEmpty:true},(cell,col) => {
          if (col<=offset) return;
          cell.alignment = { wrapText:true, vertical:'middle', ...(col===offset+6 ? {horizontal:'center'} : {}) };
          if (i % 2 === 0) cell.fill = { type:'pattern',pattern:'solid',fgColor:{argb:'FFF1F7F6'} };
        });
        row.height = Math.min(390, Math.max(28,...Array.from(row.values.slice(1),(value,index) => {
          const width=Math.max(5,tab.getColumn(index+1).width-2);
          const lines=String(value?.result ?? value ?? '').split(/\r?\n/)
            .reduce((count,line) => count+Math.max(1,Math.ceil(line.length/width)),0);
          return 15*lines+9;
        })));
      });
      if (d.situacion==='SABATICO') tab.mergeCells(start,offset+5,start,offset+14);
      if (tab.rowCount > start) for (const col of [1,2,3,4,13]) tab.mergeCells(start,offset+col,tab.rowCount,offset+col);
    });
  }
  return Buffer.from(await book.xlsx.writeBuffer());
};

export const scheduleReport = (periodId, careerCode) => readSnapshot(async (tx) => {
  if (!['EIIB','CPG'].includes(careerCode)) invalid('Selecciona una carrera.');
  const period = await periodOf(periodId,tx);
  if(period.horario_importado&&period.horario_estado!=='FINALIZADO')conflict('El horario todavía está en revisión.');
  const [schedule, info, currentCareer] = await Promise.all([
    getSchedule(period.id,tx), institution(period,tx),
    one('SELECT id,nombre FROM public.carrera WHERE codigo=$1',[careerCode],tx),
  ]);
  const groups = schedule.grupos.filter((g) => g.carrera === careerCode);
  const assignments = new Map(schedule.asignaciones.map((a) => [a.id,a]));
  const list = groups.map((group) => ({
    grupo: group,
    sesiones: schedule.sesiones.filter((s) => s.grupos.includes(group.id)).map((s) => ({
      ...s,
      titulo: s.tipo === 'TUTORIA' ? 'Tutoría' : s.tipo === 'ACTIVIDAD_JP' ? s.actividad :
        assignments.get(s.asignacion_id)?.ofertas.map((o) => `${o.codigo} ${o.nombre}`).join(' / ') || [s.codigo_importado,s.nombre_importado].filter(Boolean).join(' '),
      participantes: s.docentes.map((id) => schedule.docentes.find((d) => d.docente_id === id)).filter(Boolean).map((d) => d.nombre_completo),
    })),
  }));
  const documents = await rows(`SELECT l.documento_id id,d.tipo,d.numero,d.nombre_archivo,l.orden
    FROM public.documento_horario l JOIN public.documento d ON d.id=l.documento_id
    WHERE l.periodo_id=$1 AND l.carrera_id=$2 AND l.incluir_en_pdf ORDER BY l.orden,l.id`,[period.id,currentCareer.id],tx);
  return { institucion:info, periodo:schedule.periodo, carrera:groups[0]?.carrera_nombre || currentCareer.nombre, grupos:list, documentos:documents };
});

const days = ['Lunes','Martes','Miércoles','Jueves','Viernes'];
const hour = (n) => { const minutes=Math.round(n*60); return String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0'); };
const textSafe = (text, font) => [...String(text ?? '')].map((char) => {
  if (/\s/.test(char)) return ' ';
  try { font.encodeText(char); return char; } catch { return '?'; }
}).join('');
const wrap = (value,font,size,width) => {
  const lines = [];
  let line = '';
  for (const word of textSafe(value,font).split(/\s+/)) {
    if (!word) continue;
    if (line && font.widthOfTextAtSize(line+' '+word,size) > width) { lines.push(line); line=''; }
    if (font.widthOfTextAtSize(word,size) <= width) { line += (line ? ' ' : '') + word; continue; }
    for (const char of word) {
      if (line && font.widthOfTextAtSize(line+char,size) > width) { lines.push(line); line=''; }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
};
const addSchedulePages = async (pdf,report) => {
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const color = rgb(.08,.19,.23);
  const headings = [report.institucion.universidad,report.institucion.facultad,report.institucion.departamento,
    `Horario ${report.periodo.anio}-${report.periodo.semestre} · ${report.carrera}`];
  for (const entry of report.grupos.length ? report.grupos : [{ grupo:null, sesiones:[] }]) {
    let page, y;
    const print = (value, font, size, x, at) => page.drawText(textSafe(value,font), {x,y:at,size,font,color});
    const header = () => {
      page = pdf.addPage([842,595]);
      y=554;
      for (const line of headings.flatMap((line) => wrap(line,bold,12,770))) { print(line,bold,12,36,y); y-=18; }
      const group = entry.grupo;
      for (const line of wrap(group ? `Ciclo ${group.ciclo} · Sección ${group.seccion} · Plan ${group.plan}` : 'Sin grupos registrados',bold,11,770)) {
        print(line,bold,11,36,y); y-=16;
      }
      y-=12;
    };
    header();
    const left=36, width=770, timeWidth=70, column=(width-timeWidth)/5, height=28;
    const border=rgb(.72,.79,.81);
    const cell=(x,top,w,h,fill) => page.drawRectangle({x,y:top-h,width:w,height:h,color:fill,borderColor:border,borderWidth:.6});
    cell(left,y,width,20,rgb(.89,.95,.96));
    print('Hora',bold,9,left+5,y-13);
    days.forEach((day,i) => print(day,bold,9,left+timeWidth+i*column+5,y-13));
    const top=y-20;
    for (let h=7;h<20;h+=1) {
      const row=top-(h-7)*height;
      const fill=h===13 ? rgb(.94,.94,.94) : rgb(1,1,1);
      cell(left,row,timeWidth,height,fill);
      print(hour(h)+'–'+hour(h+1),regular,8,left+4,row-16);
      for (let i=0;i<5;i+=1) cell(left+timeWidth+i*column,row,column,height,fill);
      if (h===13&&!entry.sesiones.some(s=>s.inicio<14&&s.fin>13)) print('Almuerzo',regular,9,left+timeWidth+5,row-16);
    }
    for (const s of entry.sesiones) {
      const x=left+timeWidth+(s.dia-1)*column;
      const row=top-(s.inicio-7)*height;
      const h=(s.fin-s.inicio)*height;
      const tutor=s.tipo==='TUTORIA';
      cell(x,row,column,h,tutor ? rgb(.92,.94,.97) : rgb(.86,.95,.93));
      const details=[s.titulo,!tutor && s.participantes.join(' / '),!tutor && s.ambiente_codigo].filter(Boolean);
      const lines=details.flatMap((line) => wrap(line,regular,7,column-8));
      const visible=Math.floor((h-4)/7);
      if (visible===3) {
        details.forEach((detail,i) => {
          const parts=wrap(detail,regular,7,column-8);
          print(parts.length>1 ? parts[0].slice(0,-3)+'…' : parts[0] || '',regular,7,x+4,row-8-i*7);
        });
      } else lines.slice(0,visible).forEach((line,i) => print(i===visible-1 && lines.length>visible ? line.slice(0,-3)+'…' : line,regular,7,x+4,row-8-i*7));
    }
    if (!entry.sesiones.length) continue;
    print('Consulta el detalle de las sesiones en las páginas siguientes.',regular,8,left,top-13*height-15);
    header();
    for (const [index,day] of days.entries()) {
      if (y<78) header();
      print(day,bold,11,36,y); y-=17;
      const sessions = entry.sesiones.filter((s) => s.dia === index+1);
      if (!sessions.length) { print('Sin sesiones',regular,9,50,y); y-=22; continue; }
      for (const s of sessions) {
        const details = [s.titulo, s.tipo!=='TUTORIA' && s.participantes.join(' / '),
          s.tipo!=='TUTORIA' && s.ambiente_codigo && `${s.ambiente_codigo} · ${s.ambiente_nombre}`,
          s.excepcion && `Excepción: ${s.excepcion}`].filter(Boolean);
        const lines = details.flatMap((line) => wrap(line,regular,10,652));
        if (y<52 || (lines.length<=16 && y-lines.length*14<42)) { header(); print(day+' (continuación)',bold,11,36,y); y-=17; }
        print(hour(s.inicio)+' - '+hour(s.fin),bold,9,50,y);
        for (const line of lines) {
          if (y<42) { header(); print(day+' · '+hour(s.inicio)+' (continuación)',bold,11,36,y); y-=17; }
          print(line,regular,10,142,y); y-=14;
        }
        y-=7;
      }
    }
  }
};

const finalSchedule = (periodId, careerId) => readSnapshot(async tx => {
  const period = await periodOf(periodId, tx);
  const career = await one('SELECT id,codigo,nombre FROM public.carrera WHERE id=$1', [idOf(careerId)], tx);
  if (!career) notFound('No se encontró la carrera.');
  const imported = await one(`SELECT count(*)::int total, bool_and(confirmado) confirmado
    FROM public.horario_importacion WHERE periodo_id=$1 AND original->>'carrera_id'=$2`, [period.id, career.id], tx);
  if (period.horario_estado !== 'FINALIZADO' || !imported.total || !imported.confirmado)
    conflict('Finaliza el horario de esta carrera antes de exportarlo.');
  const sessions = await rows(`SELECT g.ciclo,g.etiqueta,m.origen->>'grupo_fuente' grupo_fuente,
      s.dia,to_char(s.hora_inicio,'HH24:MI') inicio,to_char(s.hora_fin,'HH24:MI') fin,
      m.tipo,m.importacion_id,m.origen->>'nombre' nombre,COALESCE(m.origen->'bloques','[]'::jsonb) bloques,
      COALESCE(d.nombre_completo,m.origen->>'docente_original','') docente,
      COALESCE(s.aula_referencia,a.codigo,'') aula,
      COALESCE(f.cursos, (
        SELECT jsonb_agg(jsonb_build_object('codigo',ai.codigo,'nombre',ai.nombre) ORDER BY x.orden)
        FROM public.horario_materia_asignatura x
        JOIN public.horario_asignatura_importada ai ON ai.id=x.asignatura_importada_id
        WHERE x.materia_id=m.id
      ),'[]'::jsonb) cursos, f.id IS NOT NULL fusion
    FROM public.sesion_horario s
    JOIN public.horario_materia m ON m.id=s.materia_importada_id AND m.periodo_id=s.periodo_id
    JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
    LEFT JOIN public.horario_fusion f ON f.materia_principal_id=m.id AND f.periodo_id=m.periodo_id
    LEFT JOIN public.docente d ON d.id=COALESCE(s.docente_id,m.docente_id)
    LEFT JOIN public.ambiente a ON a.id=s.ambiente_id
    WHERE s.periodo_id=$1 AND g.carrera_id=$2 AND ${visibleMatter('m')}
    ORDER BY g.ciclo NULLS LAST,s.dia,s.hora_inicio,g.etiqueta,s.id`, [period.id, career.id], tx);
  if (!sessions.length) conflict('La carrera no tiene bloques finalizados para exportar.');
  const info = await institution(period, tx);
  const semester = `${period.anio}-${period.semestre === 1 ? 'I' : 'II'}`;
  const headings = [info?.universidad,info?.facultad,info?.departamento,'Horario semanal · '+semester,career.nombre].filter(Boolean);
  const archives = await rows(`SELECT id,documento FROM public.horario_importacion
    WHERE periodo_id=$1 AND original->>'carrera_id'=$2 AND COALESCE(original->>'version_lectura','')<>'4'`,
  [period.id,career.id],tx);
  const recovered = new Map();
  for(const archive of archives){
    const parsed=await parseWordSchedule(archive.documento);
    recovered.set(archive.id,new Map(parsed.unidades.flatMap(unit=>unit.bloques.map(block=>
      [[block.tabla,block.fila,block.columna].join('|'),block.formato_word]))));
  }
  const cycles = [...Map.groupBy(sessions, s => s.ciclo)].map(([cycle, slots]) => ({
    title: cycle ? `Ciclo ${['','I','II','III','IV','V','VI','VII','VIII','IX','X'][cycle]}` : 'Ciclo sin indicar',
    blocks: slots.map(s => {
      const matching=s.bloques.filter(b=>b.dia===s.dia&&b.inicio!=null&&b.fin!=null&&hour(b.inicio)===s.inicio&&hour(b.fin)===s.fin);
      const source=matching.find(b=>b.aula_original===s.aula)??matching[0];
      const format=source?.formato_word??(source&&recovered.get(s.importacion_id)?.get([source.tabla,source.fila,source.columna].join('|')));
      const title=s.tipo==='TUTORIA'?'Tutoría':s.cursos.length
        ? s.cursos.map(course=>[course.codigo,course.nombre].filter(Boolean).join(' · ')).join(s.fusion?'\n':' / ')
        : s.nombre;
      return {day:s.dia,start:minutesOf(s.inicio),end:minutesOf(s.fin),format,
        text:[title,s.fusion&&'Fusionado',`${s.inicio}–${s.fin}`,s.grupo_fuente||s.etiqueta,s.docente,s.aula].filter(Boolean).join('\n')};
    }),
  }));
  return { headings, cycles, name:`horario-${career.codigo}-${semester}` };
});

const minutesOf = value => {
  const [h,m]=value.split(':').map(Number);
  return h*60+m;
};
const inkFor = fill => {
  const channels=fill.match(/../g).map(value=>parseInt(value,16)/255)
    .map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  return .2126*channels[0]+.7152*channels[1]+.0722*channels[2]<.179?'FFFFFF':'172940';
};
const widthsOf = cells => cells.reduce((sum,value)=>sum+value,0);
const scheduleGrid = ({title,blocks},font) => {
  const start=Math.min(...blocks.map(block=>block.start));
  const end=Math.max(...blocks.map(block=>block.end));
  const points=[...new Set([start,end,...blocks.flatMap(block=>[block.start,block.end]),
    ...Array.from({length:24},(_,i)=>i*60).filter(time=>time>start&&time<end)])].sort((a,b)=>a-b);
  const widths=[74],heights=[26,...points.slice(1).map(()=>23)];
  const cells=[];
  const reserve=(row,col,text,{rows=1,cols=1,format,header=false}={})=>{
    const fill=format?.fill||(header?'DDEAF9':'FFFFFF');
    cells.push({row,col,rows,cols,text,fill,ink:inkFor(fill),edges:format?.borders??{},header});
  };
  reserve(0,0,'Hora',{header:true});
  points.slice(0,-1).forEach((time,index)=>reserve(index+1,0,`${hour(time/60)}–${hour(points[index+1]/60)}`,{header:true}));
  days.forEach((day,index)=>{
    const items=blocks.filter(block=>block.day===index+1);
    const lanes=[];
    const positioned=items.map(block=>{
      let lane=lanes.findIndex(finish=>finish<=block.start);
      if(lane<0)lane=lanes.length;
      lanes[lane]=block.end;
      return {...block,lane};
    });
    const base=widths.length,count=Math.max(lanes.length,1);
    widths.push(...Array(count).fill(205/count));
    reserve(0,base,day,{cols:count,header:true});
    const occupied=new Set();
    for(const block of positioned){
      const row=points.indexOf(block.start)+1,rows=points.indexOf(block.end)+1-row;
      reserve(row,base+block.lane,block.text,{rows,format:block.format});
      for(let i=0;i<rows;i++)occupied.add(`${row+i}|${block.lane}`);
    }
    for(let row=1;row<points.length;row++){
      for(let lane=0;lane<count;lane++){
        if(!occupied.has(`${row}|${lane}`))reserve(row,base+lane,'');
      }
    }
  });
  for(const cell of cells){
    const width=widthsOf(widths.slice(cell.col,cell.col+cell.cols));
    cell.lines=cell.text.split('\n').flatMap(line=>wrap(line,font,9,width-12));
    const available=widthsOf(heights.slice(cell.row,cell.row+cell.rows));
    if(cell.lines.length*12+12>available)heights[cell.row+cell.rows-1]+=cell.lines.length*12+12-available;
  }
  return {title,widths,heights,cells};
};

const pdfColor = value => rgb(...value.match(/../g).map(part=>parseInt(part,16)/255));
const borderOf = (cell,edge)=>cell.edges[edge]??{style:'single',color:'CAD4E1',size:4};
const visibleBorder = edge=>!['nil','none'].includes(edge.style);
const finalSchedulePdf = async ({headings,cycles}) => {
  const pdf=await PDFDocument.create();
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  for(const grid of cycles){
    const width=widthsOf(grid.widths)+64;
    const titles=[...headings,grid.title].flatMap(line=>wrap(line,bold,12,width-64));
    const topHeight=titles.length*17+24;
    const height=Math.max(842,widthsOf(grid.heights)+topHeight+40);
    const page=pdf.addPage([width,height]);
    titles.forEach((line,i)=>page.drawText(line,{x:32,y:height-28-i*17,font:bold,size:12,color:pdfColor('172940')}));
    for(const cell of grid.cells){
      const x=32+widthsOf(grid.widths.slice(0,cell.col));
      const top=height-topHeight-10-widthsOf(grid.heights.slice(0,cell.row));
      const w=widthsOf(grid.widths.slice(cell.col,cell.col+cell.cols));
      const h=widthsOf(grid.heights.slice(cell.row,cell.row+cell.rows));
      page.drawRectangle({x,y:top-h,width:w,height:h,color:pdfColor(cell.fill)});
    }
    for(const cell of grid.cells){
      const x=32+widthsOf(grid.widths.slice(0,cell.col));
      const top=height-topHeight-10-widthsOf(grid.heights.slice(0,cell.row));
      const w=widthsOf(grid.widths.slice(cell.col,cell.col+cell.cols));
      const h=widthsOf(grid.heights.slice(cell.row,cell.row+cell.rows));
      const segments={top:[x,top,x+w,top],bottom:[x,top-h,x+w,top-h],left:[x,top,x,top-h],right:[x+w,top,x+w,top-h]};
      for(const [side,[x1,y1,x2,y2]] of Object.entries(segments)){
        const edge=borderOf(cell,side);
        if(!visibleBorder(edge))continue;
        const thickness=edge.size/8;
        const offsets=edge.style==='double'?[-thickness/2,thickness/2]:[0];
        const dashArray=edge.style.includes('dash')?[3,2]:edge.style==='dotted'?[1,2]:undefined;
        for(const offset of offsets){
          const dx=x1===x2?offset:0,dy=y1===y2?offset:0;
          page.drawLine({start:{x:x1+dx,y:y1+dy},end:{x:x2+dx,y:y2+dy},
            thickness:thickness/offsets.length,color:pdfColor(edge.color),dashArray});
        }
      }
      cell.lines.forEach((line,i)=>page.drawText(line,{x:x+6,y:top-13-i*12,font,size:9,color:pdfColor(cell.ink)}));
    }
  }
  return Buffer.from(await pdf.save());
};

const excelBorder = edge => visibleBorder(edge)?{
  style:({double:'double',dashed:'dashed',dotted:'dotted'})[edge.style]||(edge.size>=12?'medium':'thin'),
  color:{argb:'FF'+edge.color},
}:{style:undefined};
const finalScheduleExcel = async ({headings,cycles}) => {
  const workbook=new ExcelJS.Workbook();
  for(const grid of cycles){
    const sheet=workbook.addWorksheet(grid.title.slice(0,31));
    sheet.columns=grid.widths.map(width=>({width:Math.max(2,width/5.7)}));
    for(const line of [...headings,grid.title]){
      const row=sheet.addRow([line]);
      sheet.mergeCells(row.number,1,row.number,grid.widths.length);
      row.font={bold:true};
      row.height=20;
    }
    const first=sheet.rowCount+1;
    grid.heights.forEach((height,index)=>{sheet.getRow(first+index).height=Math.min(height*1.2,409);});
    for(const cell of grid.cells){
      const r=first+cell.row,c=cell.col+1;
      if(cell.rows>1||cell.cols>1)sheet.mergeCells(r,c,r+cell.rows-1,c+cell.cols-1);
      const target=sheet.getCell(r,c);
      target.value=cell.text;
      target.alignment={wrapText:true,vertical:'top'};
      target.font={size:10,bold:cell.header,color:{argb:'FF'+cell.ink}};
      target.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF'+cell.fill}};
      target.border=Object.fromEntries(['top','bottom','left','right'].map(side=>[side,excelBorder(borderOf(cell,side))]));
    }
    sheet.views=[{state:'frozen',xSplit:1,ySplit:first}];
    sheet.pageSetup={orientation:'landscape',paperSize:8,fitToPage:true,fitToWidth:1,fitToHeight:0};
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
};

const xml = value => String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
  .replace(/[&<>]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[char]);
const wordParagraph = (value,color='172940',bold=false) => String(value??'').split('\n').map(line =>
  `<w:p><w:pPr><w:spacing w:after="0" w:line="240"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="${color}"/>${bold?'<w:b/>':''}</w:rPr><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`).join('');
const finalScheduleWord = ({headings,cycles}) => {
  const zip=new JSZip();
  const table=grid=>{
    const allRows=grid.heights.map((height,index)=>{
      const cells=grid.cells.filter(cell=>cell.row<=index&&cell.row+cell.rows>index).sort((a,b)=>a.col-b.col);
      const content=cells.map(cell=>{
        const first=cell.row===index,last=cell.row+cell.rows-1===index;
        const edges=['top','left','bottom','right'].map(side=>{
          const edge=borderOf(cell,side);
          const style=(side==='top'&&!first)||(side==='bottom'&&!last)?'nil':edge.style;
          const allowed=['nil','none','single','double','dashed','dotted','thick'];
          return `<w:${side} w:val="${allowed.includes(style)?style:'single'}" w:sz="${edge.size}" w:color="${edge.color}"/>`;
        }).join('');
        const width=widthsOf(grid.widths.slice(cell.col,cell.col+cell.cols));
        return `<w:tc><w:tcPr><w:tcW w:w="${Math.round(width*20)}" w:type="dxa"/>`+
          (cell.cols>1?`<w:gridSpan w:val="${cell.cols}"/>`:'')+
          (cell.rows>1?(first?'<w:vMerge w:val="restart"/>':'<w:vMerge/>'):'')+
          `<w:tcBorders>${edges}</w:tcBorders><w:shd w:val="clear" w:fill="${cell.fill}"/></w:tcPr>`+
          (first?wordParagraph(cell.text,cell.ink,cell.header):'<w:p/>')+'</w:tc>';
      }).join('');
      return `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${Math.round(height*20)}" w:hRule="atLeast"/>${index===0?'<w:tblHeader/>':''}</w:trPr>${content}</w:tr>`;
    }).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="${Math.round(widthsOf(grid.widths)*20)}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>`+
      `<w:tblGrid>${grid.widths.map(width=>`<w:gridCol w:w="${Math.round(width*20)}"/>`).join('')}</w:tblGrid>${allRows}</w:tbl>`;
  };
  const body=cycles.map((cycle,i)=>(i?'<w:p><w:r><w:br w:type="page"/></w:r></w:p>':'')+
    [...headings,cycle.title].map(line=>wordParagraph(line,'172940',true)).join('')+table(cycle)).join('');
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml',`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="23810" w:h="16838" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
};

const finalScheduleFormats = new Map([
  ['pdf',['application/pdf',finalSchedulePdf]],
  ['docx',['application/vnd.openxmlformats-officedocument.wordprocessingml.document',finalScheduleWord]],
  ['xlsx',['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',finalScheduleExcel]],
]);
export const exportFinalSchedule = async (periodId,careerId,format) => {
  const handler=finalScheduleFormats.get(format);
  if(!handler)invalid('Selecciona PDF, Word o Excel.');
  const schedule=await finalSchedule(periodId,careerId);
  const metrics=await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  const cycles=schedule.cycles.map(cycle=>scheduleGrid(cycle,metrics));
  return {mime:handler[0],bytes:await handler[1]({...schedule,cycles}),name:`${schedule.name}.${format}`};
};

export const exportSchedule = async (periodId,career,documentIds = [],position = 'ANTES') => {
  if (!Array.isArray(documentIds) || documentIds.length>20 || !['ANTES','DESPUES'].includes(position)) invalid('Revisa la selección y el orden de documentos.');
  const ids = documentIds.map(idOf);
  if (new Set(ids).size !== ids.length) invalid('Los documentos no se pueden repetir.');
  const report = await scheduleReport(periodId,career);
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Horarios ${report.periodo.anio}-${report.periodo.semestre} ${career}`);
  const addDocuments = async () => {
    for (const id of ids) {
      if (!report.documentos.some((d) => d.id===id)) invalid('El documento seleccionado no está vinculado al horario.');
      const row = await one('SELECT contenido_pdf FROM public.documento WHERE id=$1',[id]);
      if (!row?.contenido_pdf) notFound('Uno de los documentos seleccionados no tiene PDF.');
      const attachment = await validatePdf(row.contenido_pdf);
      for (const page of await pdf.copyPages(attachment,attachment.getPageIndices())) pdf.addPage(page);
    }
  };
  if (position==='ANTES') await addDocuments();
  await addSchedulePages(pdf,report);
  if (position==='DESPUES') await addDocuments();
  return Buffer.from(await pdf.save());
};

