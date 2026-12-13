import JSZip from 'jszip';
import {DOMParser} from '@xmldom/xmldom';
import {createHash} from 'node:crypto';
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const children=node=>Array.from(node?.childNodes??[]).filter(n=>n.nodeType===1);
const local=(node,name)=>node.localName===name;
const child=(node,name)=>children(node).find(n=>local(n,name));
const val=node=>node?.getAttributeNS(W,'val');
const hexColor=value=>/^[0-9A-F]{6}$/i.test(value??'')?value.toUpperCase():null;
const cellFormat=(properties,tableProperties)=>{
 const shade=child(properties,'shd');
 const fill=hexColor((shade??child(tableProperties,'shd'))?.getAttributeNS(W,'fill'));
 const edges=child(properties,'tcBorders');
 const borders=Object.fromEntries(['top','bottom','left','right'].flatMap(side=>{
  const edge=child(edges,side)??child(edges,side==='left'?'start':side==='right'?'end':side);
  if(!edge||!val(edge))return [];
  return [[side,{style:val(edge),size:Number(edge.getAttributeNS(W,'sz'))||4,color:hexColor(edge.getAttributeNS(W,'color'))??'000000'}]];
 }));
 return {fill,borders};
};
export const wordKey=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const courseCodePattern=/^[A-Z]{2,5}\d{1,4}$/;
const sharedRowCodes=value=>{
 const parts=String(value??'').split('/').map(code=>code.replace(/\s+/g,'').toUpperCase());
 return parts.every(code=>/^[A-Z0-9][A-Z0-9._-]*$/.test(code))?[...new Set(parts)]:[];
};
const comparableCourseName=value=>wordKey(value).replace(/\b(\p{L}{4,})s\b/gu,'$1');
const courseNameVariant=(left,right)=>{
 const a=comparableCourseName(left),b=comparableCourseName(right);
 if(a===b)return true;
 if(a.split(' ').length>=3&&b.startsWith(a+' '))return true;
 return a.length>=12&&a.length===b.length&&Array.from(a).filter((char,index)=>char!==b[index]).length===1;
};
const romans=['','I','II','III','IV','V','VI','VII','VIII','IX','X'];
const plain=node=>{
 if(['txbxContent','drawing','pict','tbl'].includes(node.localName))return '';
 if(node.localName==='t')return node.textContent;
 if(['br','cr'].includes(node.localName))return '\n';
 if(node.localName==='tab')return ' ';
 return children(node).map(plain).join(node.localName==='p'?'':'');
};
const paragraphs=node=>children(node).filter(n=>local(n,'p')).map(plain).map(s=>s.trim()).filter(Boolean);
const hourValue=value=>{
 const minutes=Number(value.slice(-2));
 return minutes<60?Number(value.slice(0,-2).replace(':',''))+minutes/60:NaN;
};
const ranges=text=>[...text.matchAll(/\b(\d{1,2}:\d{2}|\d{4})\s*(?:a|[-–])\s*(\d{1,2}:\d{2}|\d{4})\b/gi)]
 .map(([,start,end])=>({inicio:hourValue(start),fin:hourValue(end)}));
const teacherPattern=/\b(?:Dr\.?|Dra\.?|Mg\.?|Mag\.?|Lic\.?|Prof\.?|Porf\.?)\s+[\p{L}][\p{L}.'’\-]*(?:\s+[\p{L}][\p{L}.'’\-]*){0,4}/giu;
const findTeacher=text=>{
 const matches=[...String(text).matchAll(teacherPattern)].map(match=>({
  value:match[0].replace(/\s+(?:Aula|Grupo|Ciclo)\b.*$/iu,'').replace(/\s+/gu,' ').trim(),index:match.index,
 })).filter(match=>match.value);
 const match=matches[0];
 if(!match)return null;
 const source=String(text).slice(match.index);
 const [first,...rest]=source.split('\n');
 const surname=wordKey(first).split(' ').at(-1);
 if(rest.length&&wordKey(rest[0])===surname&&wordKey(match.value)===wordKey(first)+' '+surname)
  return {...match,value:first.trim()};
 return match;
};
const courseName=(text,code)=>{
 const index=text.toUpperCase().indexOf(code.toUpperCase());
 if(index<0)return '';
 let value=text.slice(index+code.length);
 const teacher=findTeacher(value);
 if(teacher)value=value.slice(0,teacher.index);
 return value.replace(/\bgrupo\s*[AB]\b[\s\S]*$/iu,'').replace(/\baula\s*[:#-]?\s*\S+[\s\S]*$/iu,'')
  .replace(/\b(?:lunes|martes|miércoles|miercoles|jueves|viernes)\b[\s\S]*$/iu,'')
  .replace(/[\s:;,.-]+$/u,'').trim();
};
const uncodedCourseName=text=>{
 let value=String(text??'');
 const teacher=findTeacher(value);
 if(teacher)value=value.slice(0,teacher.index);
 return value.replace(/\bgrupo\s*[AB]\b[\s\S]*$/iu,'').replace(/\baula\s*[:#-]?\s*\S+[\s\S]*$/iu,'')
  .replace(/\b\d{1,2}:\d{2}\s*(?:a|[-–])\s*\d{1,2}:\d{2}\b[\s\S]*$/iu,'')
  .replace(/^[\s:;,.-]+|[\s:;,.-]+$/gu,'').replace(/\s+/gu,' ').trim();
};

export const parseWordSchedule=async buffer=>{
 if(!Buffer.isBuffer(buffer)||buffer.length>8*1024*1024)throw new Error('El Word debe ocupar como máximo 8 MB.');
 const zip=await JSZip.loadAsync(buffer);const entry=zip.file('word/document.xml');
 if(!entry)throw new Error('El archivo no contiene un documento Word válido.');
 const xml=await entry.async('string');if(xml.length>20_000_000||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('XML de Word no admitido.');
 const document=new DOMParser({onError:level=>{if(level!=='warning')throw new Error('XML del Word inválido.');}}).parseFromString(xml,'application/xml');
 const numberingEntry=zip.file('word/numbering.xml');
 const numbering=numberingEntry?new DOMParser().parseFromString(await numberingEntry.async('string'),'application/xml').documentElement:null;
 const romanLists=new Map(),listCounts=new Map();
 for(const num of children(numbering).filter(n=>local(n,'num'))){
  const id=num.getAttributeNS(W,'numId'),abstractId=val(child(num,'abstractNumId'));
  const abstract=children(numbering).find(n=>local(n,'abstractNum')&&n.getAttributeNS(W,'abstractNumId')===abstractId);
  const firstLevel=n=>children(n).find(item=>local(item,'lvl')&&item.getAttributeNS(W,'ilvl')==='0');
  const override=children(num).find(n=>local(n,'lvlOverride')&&n.getAttributeNS(W,'ilvl')==='0');
  const level=child(override,'lvl')??firstLevel(abstract);
  if(/^(?:upper|lower)Roman$/.test(val(child(level,'numFmt'))??''))
   romanLists.set(id,Number(val(child(override,'startOverride'))??val(child(level,'start'))??1));
 }
 const tables=[],seen=new Set(),references=new Map(),curricularEntries=[];
 let context={ciclo:null,aula:'',malla:null},lastGrid=null,numberedRoom='';
 const walk=node=>{
  if(local(node,'AlternateContent')){const selected=child(node,'Choice')??child(node,'Fallback');if(selected)walk(selected);return;}
  if(local(node,'p')){
   const text=plain(node),cycle=text.match(/CICLO\s*:\s*(VIII|VII|III|VI|IV|IX|II|V|I|X)\b/i),room=text.match(/Aula\s*:\s*(.+)/i);
   const numbered=text.trim().match(/^aula\s+n[.\s\u00b0\u00ba\u00aa]*\s*(\d+)$/i);
   const plan=text.match(/\bPLAN\s*:\s*(20\d{2})\b/i),studyPlan=text.match(/\bPLAN DE ESTUDIOS\s+(20\d{2})\b/i);
   const numPr=child(child(node,'pPr'),'numPr'),list=val(child(numPr,'numId'));
   let listCycle=null;
   if(romanLists.has(list)&&(val(child(numPr,'ilvl'))??'0')==='0'){
    listCycle=listCounts.has(list)?listCounts.get(list)+1:romanLists.get(list);
    listCounts.set(list,listCycle);
   }
   if(studyPlan)context={...context,malla:studyPlan[1]};
   const semester=text.match(/^(?:SEMESTRE\s*:?\s+(VIII|VII|III|VI|IV|IX|II|V|I|X)|(VIII|VII|III|VI|IV|IX|II|V|I|X)\.?\s+SEMESTRE)\s*:?\s*$/i);
   const nativeCycle=semester?romans.indexOf((semester[1]??semester[2]).toUpperCase()):
    /^SEMESTRE\s*:?\s*$/i.test(text.trim())&&listCycle>=1&&listCycle<=10?listCycle:null;
   if(cycle||nativeCycle)lastGrid=null;
   if(cycle)context={ciclo:romans.indexOf(cycle[1].toUpperCase()),aula:context.aula,
    malla:plan?.[1]??(/antigua/i.test(text)?'Antigua':null),fichaWord:Boolean(plan)};
   else if(nativeCycle)context={...context,ciclo:nativeCycle,aula:'',fichaWord:false,native:true,supplementary:false};
   else if(context.native&&/^GRUPOS\s*:?\s*$/i.test(text.trim()))context={...context,ciclo:null,aula:'',malla:null,supplementary:true};
   if(room)context={...context,aula:room[1].trim()};
   if(numbered)numberedRoom=numbered[1];
  }
  if(local(node,'tbl')){
   const rows=children(node).filter(n=>local(n,'tr'));
   const values=row=>children(row).filter(n=>local(n,'tc')).map(cell=>paragraphs(cell).join(' '));
   const headings=values(rows[0]).map(wordKey);
   if(lastGrid&&headings[1]==='codigo asignatura'&&headings[2]==='grupo'){
    const roomColumn=headings.indexOf('aula'),teacherColumn=headings.findIndex(label=>['docente','docente tutor'].includes(label));
    const number=(row,labels)=>{
     const value=row[headings.findIndex(label=>labels.includes(label))];
     return /^\d+$/.test(value??'')?Number(value):null;
    };
    lastGrid.entries=rows.slice(1).map(values).filter(row=>row[1]&&row[3]&&(lastGrid.context.native||sharedRowCodes(row[1]).length>1))
     .map(row=>({codigo:row[1].toUpperCase(),grupo:row[2],nombre:row[3],
      aula:row[roomColumn]?.replace(/^laboratorio\s+aula\s+(\d+)$/i,'Laboratorio $1')??'',
      docente:row[teacherColumn]??'',electivo:headings[4]==='requisito'&&wordKey(row[4])==='electivo',
      ciclo:lastGrid.context.ciclo,malla:lastGrid.context.malla,
      creditos:number(row,['creditos','cr']),teoria:number(row,['h t','ht','t']),practica:number(row,['h p','hp','p']),
      horas_oficiales:number(row,['t h','th','h t total','total de horas','total horas']),
      departamento:row[headings.findIndex(label=>['departamento academico','departamento'].includes(label))]??''}));
    if(lastGrid.context.native&&!lastGrid.context.supplementary)curricularEntries.push(...lastGrid.entries);
    lastGrid=null;
    return;
   }
   if(context.fichaWord&&headings.join('|')==='codigo|grupo|asignatura|aula|t|p|total oficial|creditos|departamento|docente|revision'){
    const numeric=value=>/^\d+$/.test(value)?Number(value):null;
    for(const row of rows.slice(1)){
     const [codigo,grupo,nombre,aula,teoria,practica,total,creditos,departamento,docente,revision]=values(row);
     if(!codigo)continue;
     const key=[context.ciclo,context.malla,codigo.toUpperCase()].join('|');
     const entries=references.get(key)??[];
     const entry={grupo,nombre,aula,teoria:numeric(teoria),practica:numeric(practica),
      horas_oficiales:numeric(total),creditos:numeric(creditos),departamento,docente,revision};
     entries.push(entry);
     if(lastGrid&&sharedRowCodes(codigo).length>1)(lastGrid.entries??=[]).push({...entry,codigo:codigo.toUpperCase()});
     references.set(key,entries);
    }
    return;
   }
   const codeColumn=headings.findIndex(label=>['codigo','codigo asignatura','codigo de asignatura','codigo del curso'].includes(label));
   const nameColumn=headings.findIndex(label=>['asignatura','nombre de la asignatura','nombre','curso'].includes(label));
   if(lastGrid&&codeColumn>=0&&nameColumn>=0){
    const groupColumn=headings.findIndex(label=>['grupo','seccion','grupo o seccion'].includes(label));
    const roomColumn=headings.indexOf('aula'),teacherColumn=headings.findIndex(label=>['docente','docente tutor'].includes(label));
    for(const row of rows.slice(1).map(values)){
     if(!row[nameColumn]||sharedRowCodes(row[codeColumn]).length<2)continue;
     (lastGrid.entries??=[]).push({codigo:row[codeColumn],nombre:row[nameColumn],grupo:row[groupColumn],
      aula:row[roomColumn],docente:row[teacherColumn]});
    }
    lastGrid=null;
    return;
   }
   const signature=rows.map(r=>children(r).filter(n=>local(n,'tc')).map(c=>JSON.stringify([paragraphs(c),child(c,'tcPr')?.toString()])).join('|')).join('\n');
   if(!/horas/i.test(signature)||!/(LUN|LUNES)/i.test(signature)){children(node).forEach(walk);return;}
   const tableContext={...context,aula:numberedRoom||context.aula};
   numberedRoom='';
   if(context.native||context.fichaWord)context={...context,aula:''};
   const hash=createHash('sha256').update(JSON.stringify(tableContext)+signature).digest('hex');
   if(!seen.has(hash)){
    seen.add(hash);
    const table={rows,context:tableContext,numero:tables.length+1};
    tables.push(table);
    lastGrid=table;
   }
   return;
  }
  children(node).forEach(walk);
 };
 walk(document.documentElement);
 if(!tables.length)throw new Error('No se encontraron tablas con horas y días de lunes a viernes.');
 const units=[],warnings=[];
 for(const table of tables){
  const rowData=[],anchors=[],occupancy=[];
  const tableProperties=child(table.rows[0]?.parentNode,'tblPr');
  let active=new Map(),column=Number(val(child(child(table.rows[0],'trPr'),'gridBefore')))||0,clockColumn=0;
  const dayColumns=new Map();
  for(const cell of children(table.rows[0]).filter(n=>local(n,'tc'))){
   const span=Number(val(child(child(cell,'tcPr'),'gridSpan')))||1,text=wordKey(paragraphs(cell).join(' '));
   const day=['lun','mar','mie','jue','vie'].findIndex(d=>text.startsWith(d));
   if(text==='horas')clockColumn=column;
   for(let k=0;k<span;k++)if(day>=0)dayColumns.set(column+k,day+1);
   column+=span;
  }
  let clockMerge=null;
  for(let r=1;r<table.rows.length;r++){
   let col=Number(val(child(child(table.rows[r],'trPr'),'gridBefore')))||0;
   const next=new Map(),occupied=new Map();
   rowData[r]=null;
   for(const cell of children(table.rows[r]).filter(n=>local(n,'tc'))){
    const properties=child(cell,'tcPr'),span=Number(val(child(properties,'gridSpan'))||1),merge=child(properties,'vMerge');
    const continuation=merge&&val(merge)!=='restart';
    const text=paragraphs(cell).join('\n');
    if(col===clockColumn){
     const explicit=ranges(text);
     if(explicit.length&&explicit.every((slot,index)=>slot.inicio>=0&&slot.fin<=24&&slot.inicio<slot.fin&&
       (!index||explicit[index-1].fin===slot.inicio))){
      rowData[r]={inicio:explicit[0].inicio,fin:explicit.at(-1).fin,row:r,end:r};
      clockMerge=merge&&!continuation?rowData[r]:null;
     }else if(continuation&&clockMerge&&!text&&clockMerge.end===r-1){
      clockMerge.end=r;
      rowData[r]=clockMerge;
     }else clockMerge=null;
    }else{
     const prior=active.get(col),continues=continuation&&prior?.col===col&&prior.span===span;
     const anchor=continues?prior:{text,row:r,end:r,col,span,format:cellFormat(properties,tableProperties),doubt:continuation?'La continuación vertical no tiene una celda de inicio inequívoca.':null};
     if(continues){
      anchor.end=r;
      const continuationFormat=cellFormat(properties,tableProperties);
      anchor.format.fill??=continuationFormat.fill;
      if(continuationFormat.borders.bottom)anchor.format.borders.bottom=continuationFormat.borders.bottom;
      if(text)anchor.text=[anchor.text,text].filter(Boolean).join('\n');
     }else anchors.push(anchor);
     for(let k=0;k<span;k++){
      occupied.set(col+k,anchor);
      if(merge)next.set(col+k,anchor);
     }
    }
    col+=span;
   }
   occupancy[r]=occupied;
   active=next;
  }
  const timing=cell=>{
   const covered=rowData.slice(cell.row,cell.end+1);
   if(cell.doubt)return {duda_horario:cell.doubt};
   if(covered.some(time=>!time))return {duda_horario:'Alguna fila del bloque carece de un intervalo horario inequívoco.'};
   const times=[...new Set(covered)];
   const first=times[0];
   if(first.row<cell.row){
    const priorSlot=rowData[first.row-1];
    // A continuation row does not repeat the preceding hour when the course starts at the next labeled slot.
    const columns=Array.from({length:cell.span},(_,i)=>cell.col+i);
    const precedingOwnsSlot=columns.every(col=>{
     const owner=occupancy[first.row]?.get(col);
     return owner?.text&&owner.row<=priorSlot?.row&&owner.end===cell.row-1;
    });
    if(!precedingOwnsSlot||priorSlot?.fin!==first.inicio||times[1]?.inicio!==first.fin)
     return {duda_horario:'El bloque empieza dentro de una celda de horas combinada, sin un límite inequívoco.'};
    times.shift();
   }
   if(times.some((time,index)=>index>0&&time.inicio!==times[index-1].fin))
    return {duda_horario:'Las filas del bloque tienen horas discontinuas o superpuestas.'};
   return {inicio:times[0].inicio,fin:times.at(-1).fin};
  };
  for(const cell of anchors){
   const manualNote=table.context.fichaWord?cell.text.split('\n').find(line=>/^Revisión:/i.test(line)):null;
   const courseText=manualNote?cell.text.replace(manualNote,'').trim():cell.text;
   const codigos=[...new Set([...courseText.matchAll(/\b([A-Z]{2,5}\d{1,4})\b/gi)].map(match=>match[1].toUpperCase()))];
   const code=codigos[0]??null,tutoria=/tutor[ií]a/i.test(cell.text);
   const name=code?courseName(courseText,code):tutoria?'Tutoría':uncodedCourseName(courseText);
   if(!code&&!tutoria&&name.length<4)continue;
   const days=[...new Set(Array.from({length:cell.span},(_,i)=>dayColumns.get(cell.col+i)))];
   const day=days.length===1?days[0]??null:null;
   const timingResult=timing(cell);
   const doubt=day==null?'La celda abarca columnas sin un único día identificado.':timingResult.duda_horario;
   const sharedGroup=table.context.fichaWord&&/grupo\s*A\s+y\s+B\b/i.test(courseText);
   const sections=sharedGroup?[]:[...courseText.matchAll(/grupo\s*([AB])\b/gi)].map(m=>m[1].toUpperCase());
   const normalizedName=wordKey(name.replace(/\bgrupo(?:\s*[AB])?\s*$/i,''));
   const nativeEntries=table.entries??[];
   const exactNativeMatches=nativeEntries.filter(entry=>code?
    entry.codigo===code||sharedRowCodes(entry.codigo).length>1&&codigos.every(value=>sharedRowCodes(entry.codigo).includes(value)):
    wordKey(entry.nombre)===normalizedName);
   const nativeMatches=code||exactNativeMatches.length?exactNativeMatches:
    nativeEntries.filter(entry=>courseNameVariant(normalizedName,entry.nombre));
   const nativeRef=nativeMatches.length===1?nativeMatches[0]:null;
   const roomReference=table.context.supplementary&&table.context.aula&&!nativeMatches.length&&!code&&normalizedName==='eapiis';
   const curricularMatches=table.context.supplementary&&nativeRef?curricularEntries.filter(entry=>entry.codigo===nativeRef.codigo):[];
   const curricularRef=curricularMatches.length===1?curricularMatches[0]:null;
   const curricularCycle=curricularRef?.ciclo??table.context.ciclo,malla=curricularRef?.malla??table.context.malla;
   const nativeGroup=wordKey(nativeRef?.grupo);
   if(!sections.length&&!sharedGroup&&['a','b'].includes(nativeGroup))sections.push(nativeGroup.toUpperCase());
   for(const section of new Set(sections.length?sections:[''])){
    const entries=references.get([table.context.ciclo,table.context.malla,code].join('|'))??[];
    const matches=entries.filter(entry=>{
     const group=wordKey(entry.grupo);
     return wordKey(entry.nombre)===wordKey(name)&&
      (sharedGroup?group==='a y b':section?group===wordKey(section):['','unico'].includes(group));
    });
    const reference=matches.length===1?matches[0]:null;
    const explicitRoom=cell.text.match(new RegExp('grupo\\s*'+section+'\\s*:?\\s*aula\\s*(\\w+)','i'))?.[1];
    const cpgRoom=table.context.fichaWord?courseText.match(/^Aula:\s*(.+)$/im)?.[1]||reference?.aula:'';
    const sectionMatches=nativeMatches.filter(entry=>wordKey(entry.grupo)===wordKey(section));
    const groupMatches=sectionMatches.length?sectionMatches:nativeMatches.filter(entry=>['','unico','unica'].includes(wordKey(entry.grupo)));
    const nameMatches=groupMatches.filter(entry=>wordKey(entry.nombre)===normalizedName);
    const nativeSubject=nameMatches.length===1?nameMatches[0]:groupMatches.length===1?groupMatches[0]:null;
    const tableTeacher=!tutoria&&nativeSubject&&nativeSubject.docente;
    const teacher=tutoria?'':tableTeacher||reference?.docente||(!table.context.fichaWord?findTeacher(cell.text)?.value:'')||'';
    const room=tutoria?'':cpgRoom||explicitRoom||(/Aula\s*(\d+)/i.exec(cell.text)?.[1])||nativeSubject?.aula||table.context.aula;
    const inferredCode=!tutoria&&!code&&courseCodePattern.test(nativeSubject?.codigo??'')?nativeSubject.codigo:'';
    const sheetCodes=sharedRowCodes(nativeSubject?.codigo);
    const sharedCodes=!tutoria&&sheetCodes.length>1;
    const courseCodes=sharedCodes?sheetCodes:inferredCode?[inferredCode]:codigos;
    const title=roomReference?'Aula '+room:inferredCode||sharedCodes?nativeSubject.nombre:name;
    const identity=roomReference?'REFERENCIA_AULA|'+room:[curricularCycle,courseCodes.length>1?courseCodes.slice().sort().join('+'):courseCodes[0]||wordKey(name)||'TUTORIA',section].join('|');
    const key=!roomReference&&units.some(u=>u.clave===identity&&wordKey(u.malla)!==wordKey(malla))
     ? identity+'|'+wordKey(malla) : identity;
    const peer=units.find(u=>u.clave===key);
    const differentTitle=peer&&courseCodes.length===1&&
     wordKey(peer.nombre).replaceAll(' ','')!==wordKey(title).replaceAll(' ','');
    const unitKey=differentTitle?key+'|'+wordKey(title):key;
    let unit=units.find(u=>u.clave===unitKey);
    if(differentTitle){peer.fuente_contradictoria=true;
     const warning='El mismo código aparece con nombres distintos: '+title+'.';
     if(!peer.alertas.includes(warning))peer.alertas.push(warning);
    }
    if(!unit){unit={clave:unitKey,codigo:courseCodes[0]??'',codigos:courseCodes,
     ...(sharedCodes&&{codigos_compartidos:true}),
     asignaturas:sharedCodes?sheetCodes.map(codigo=>({codigo,nombre:title,creditos:nativeSubject.creditos,teoria:nativeSubject.teoria,practica:nativeSubject.practica})):inferredCode?[{...nativeSubject,codigo:inferredCode,nombre:title}]:codigos.map(codigo=>({codigo,nombre:courseName(courseText,codigo),...(codigo===code&&reference?reference:{})})),
     ...(sharedGroup&&{grupo_fuente:'A y B'}),
     nombre:title||code,ciclo:!table.context.fichaWord&&!table.context.native&&/laboratorio/i.test(room)?null:curricularCycle,ciclo_referencia:curricularCycle,seccion:section,malla,
     docente_original:teacher,aula_original:room,tipo:roomReference?'REFERENCIA_AULA':tutoria?'TUTORIA':'CLASE',bloques:[],alertas:[]};units.push(unit);}
    if(differentTitle){unit.codigo_por_verificar=true;unit.fuente_contradictoria=true;
     const warning='El código del Word también identifica '+peer.nombre+'. Verifica el código de '+title+'.';
     if(!unit.alertas.includes(warning))unit.alertas.push(warning);
    }
    const electiveSlot=nativeEntries.length>0&&!tutoria&&!courseCodes.length&&/^electivo\b/.test(normalizedName);
    const listedElectives=electiveSlot?nativeEntries.filter(entry=>entry.electivo):[];
    if(electiveSlot)unit.asignaturas_posibles=listedElectives.filter(entry=>courseCodePattern.test(entry.codigo))
     .map(({codigo,nombre,docente})=>({codigo,nombre,docente}));
    const pendingRoom=unit.asignaturas_posibles?.length>1;
    if(pendingRoom){unit.aula_original='';unit.aula_por_verificar=true;}
    const nativeCandidates=nativeSubject?.codigo||listedElectives.map(entry=>entry.codigo).join(' / ');
    const nativeNote=table.context.native&&!tutoria&&!roomReference&&!courseCodes.length?
     (nativeCandidates?'Código por verificar en la ficha del Word: '+nativeCandidates+'.':'No se encontró un código inequívoco en la ficha del Word.'):'';
    const note=manualNote?.replace(/^Revisión:\s*/i,'')||reference?.revision||nativeNote||
     (table.context.fichaWord&&!tutoria&&code&&!reference&&!sharedCodes?'No se encontró una ficha única por código, ciclo, malla y grupo.':'');
    if(note&&!unit.alertas.includes(note))unit.alertas.push(note);
    if(!sharedCodes&&codigos.length>1&&!unit.alertas.includes('La celda contiene varios códigos; confirma que corresponden a una fusión autorizada.'))
     unit.alertas.push('La celda contiene varios códigos; confirma que corresponden a una fusión autorizada.');
    else if(title&&wordKey(unit.nombre).replaceAll(' ','')!==wordKey(title).replaceAll(' ','')){
     unit.alertas.push('El mismo código aparece con nombres distintos: '+name+'.');
     unit.fuente_contradictoria=true;
    }
    if((table.context.native||sharedCodes)&&!tutoria&&!roomReference){
     unit.revisar_docente_word=true;
     if(!nativeSubject)unit.ficha_docente_ambigua=true;
    }
    if(tableTeacher)unit.docente_desde_ficha=true;
    if(teacher&&!unit.docente_original)unit.docente_original=teacher;
    if(teacher&&unit.docente_original!==teacher&&wordKey(teacher)!==wordKey(unit.docente_original)){
     unit.alertas.push('Revisar variantes del nombre del docente: '+teacher);
     unit.fuente_contradictoria=true;
    }
    unit.bloques.push({dia:day,inicio:timingResult.inicio??null,fin:timingResult.fin??null,aula_original:room,
     ...(pendingRoom&&{aula_original:'',aula_fuente:room}),
     fuente:{codigos:courseCodes,nombre:title||code,docente:teacher,ciclo:curricularCycle,grupo:sharedGroup?'A y B':section,malla,aula:room},
     formato_word:{...cell.format,filas:cell.end-cell.row+1,columnas:cell.span},
     tabla:table.numero,fila:cell.row,columna:cell.col,texto:cell.text,...(doubt&&{duda_horario:doubt})});
   }
  }
 }
 for(const unit of units){
  if(!unit.ciclo&&unit.tipo!=='REFERENCIA_AULA')unit.alertas.push('Ciclo no identificado.');
  unit.estado=unit.tipo!=='CLASE'?'BLOQUEADO':unit.docente_original?'FIJO':'PENDIENTE';
  unit.bloques=[...new Map(unit.bloques.map(b=>[(b.duda_horario?[b.tabla,b.fila,b.columna]:[b.dia,b.inicio,b.fin,b.aula_original]).join('|'),b])).values()];
 }
 const separated=units.flatMap(unit=>{
  const alternatives=unit.asignaturas_posibles??[];
  // En el ciclo VII de CPG, la franja Electivo corresponde a APG77 y APG78 en paralelo.
  if(unit.ciclo!==7||unit.malla!=='2022'||wordKey(unit.nombre)!=='electivo'||
   alternatives.map(course=>course.codigo).sort().join('|')!=='APG77|APG78'||
   units.some(other=>other.ciclo===unit.ciclo&&other.malla===unit.malla&&other.seccion===unit.seccion&&
    alternatives.some(course=>course.codigo===other.codigo)))return [unit];
  const {asignaturas_posibles,ficha_docente_ambigua,...common}=unit;
  return alternatives.map(({codigo,nombre,docente})=>({...common,
   clave:[unit.ciclo,codigo,unit.seccion].join('|'),codigo,codigos:[codigo],nombre,asignaturas:[{codigo,nombre}],
   docente_original:docente,docente_desde_ficha:Boolean(docente),estado:docente?'FIJO':'PENDIENTE',
   electivas_paralelas:unit.clave,alertas:[],
  }));
 });
 return {version_lectura:4,sha256:createHash('sha256').update(buffer).digest('hex'),tablas:tables.length,unidades:separated,avisos:warnings};
};
