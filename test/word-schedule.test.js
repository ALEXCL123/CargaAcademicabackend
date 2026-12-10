import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makeWord} from './fixtures/word.js';
import {parseWordSchedule} from '../src/services/word-schedule.parser.js';
test('celdas verticales se convierten en un bloque y conservan FIJO, PENDIENTE y BLOQUEADO',async()=>{
 const parsed=await parseWordSchedule(await makeWord());
 assert.equal(parsed.tablas,1);
 const fixed=parsed.unidades.find(u=>u.codigo==='TST1');
 assert.equal(fixed.estado,'FIJO');assert.equal(fixed.docente_original,'Dr. Fijo Prueba');
 assert.deepEqual(fixed.bloques.map(b=>[b.dia,b.inicio,b.fin]),[[1,7,9]]);
 assert.equal(parsed.unidades.find(u=>u.codigo==='TST2').estado,'PENDIENTE');
 assert.equal(parsed.unidades.find(u=>u.tipo==='TUTORIA').estado,'BLOQUEADO');
 assert.equal(parsed.unidades.find(u=>u.tipo==='TUTORIA').aula_original,'');
});
test('reconoce los encabezados de horas y días sin distinguir mayúsculas',async()=>{
 const headers=['Horas','Lunes','Martes','Miércoles','Jueves','Viernes'];
 const upper=await parseWordSchedule(await makeWord('',headers.map(header=>header.toUpperCase())));
 const mixed=await parseWordSchedule(await makeWord('',headers));
 const lower=await parseWordSchedule(await makeWord('',headers.map(header=>header.toLowerCase())));
 assert.equal(upper.tablas,1);
 for(const {tablas,unidades,avisos} of [mixed,lower]){
  assert.deepEqual({tablas,unidades,avisos},{tablas:upper.tablas,unidades:upper.unidades,avisos:upper.avisos});
 }
});
test('documento real: incluye tablas flotantes, grupos A/B y docentes sin usar colores',async()=>{
 const data=await readFile(new URL('../documentos/Horario EIIB 2026-II Porf. Amalia y Carlos (1).docx',import.meta.url));
 const parsed=await parseWordSchedule(data);
 assert.ok(parsed.tablas>=11);
 assert.ok(parsed.unidades.some(u=>u.docente_original.includes('Amalia')&&u.estado==='FIJO'));
 assert.ok(parsed.unidades.some(u=>u.docente_original.includes('Carlos')&&u.estado==='FIJO'));
 assert.ok(parsed.unidades.some(u=>u.seccion==='A'));
 assert.ok(parsed.unidades.some(u=>u.seccion==='B'));
 assert.equal(parsed.unidades.length,77);
 assert.equal(parsed.unidades.filter(u=>u.estado==='FIJO').length,19);
 assert.equal(parsed.unidades.filter(u=>u.estado==='PENDIENTE').length,48);
 assert.equal(parsed.unidades.filter(u=>u.tipo==='TUTORIA').length,10);
 const all=parsed.unidades.flatMap(unit=>unit.bloques.map(block=>({unit,block})));
 assert.equal(all.length,173);
 assert.ok(all.every(({block})=>!block.duda_horario&&Number.isInteger(block.dia)));
 const wednesday=all.filter(({unit,block})=>unit.ciclo===6&&unit.seccion===''&&block.dia===3&&block.aula_original==='302')
  .map(({unit,block})=>[unit.codigo,block.inicio,block.fin]).sort((left,right)=>left[1]-right[1]);
 assert.deepEqual(wednesday,[['AEI67',14,17],['AEI62',17,18],['AEI63',18,20]]);
 const monday=parsed.unidades.find(u=>u.codigo==='AGG11');
 assert.deepEqual(monday.bloques.map(b=>[b.dia,b.inicio,b.fin,b.aula_original]),[[1,7,9,'301'],[3,7,9,'301']]);
 for(const u of parsed.unidades)assert.equal(new Set(u.bloques.map(b=>[b.dia,b.inicio,b.fin,b.aula_original].join('|'))).size,u.bloques.length);
});



test('conserva el semestre numerado en Word y separa grupos de la tabla complementaria',async()=>{
 const {default:JSZip}=await import('jszip');
 const xmlns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 const p=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>';
 const table=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(text=>'<w:tc>'+p(text)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
 const grid=(...courses)=>table([['Horas','Lunes','Martes','Miércoles','Jueves','Viernes'],['07:00 a 08:00',...courses]]);
 const sheet=(...entries)=>table([['N°','Código asignatura','Grupo','Asignatura'],...entries]);
 const heading='<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>SEMESTRE</w:t></w:r></w:p>';
 const body=p('Plan de estudios 2022')+heading+grid('Estadística General Grupo A','')+
  sheet(['1','AGG10','Único','Estadística General'])+heading+grid('Otro curso','')+
  sheet(['1','APG21','Único','Otro curso'])+p('Grupos')+p('AULA N° 404')+grid('','Estadística General Grupo B','Sin ficha','EAPIIS')+
  sheet(['2','AGG10','B','Estadística General']);
 const zip=new JSZip();
 zip.file('word/document.xml','<w:document xmlns:w="'+xmlns+'"><w:body>'+body+'</w:body></w:document>');
 zip.file('word/numbering.xml','<w:numbering xmlns:w="'+xmlns+'"><w:abstractNum w:abstractNumId="8">'+
  '<w:lvl w:ilvl="0"><w:start w:val="4"/><w:numFmt w:val="upperRoman"/></w:lvl></w:abstractNum>'+
  '<w:num w:numId="2"><w:abstractNumId w:val="8"/></w:num></w:numbering>');
 const parsed=await parseWordSchedule(await zip.generateAsync({type:'nodebuffer'}));
 assert.deepEqual(parsed.unidades.map(unit=>[unit.ciclo,unit.seccion,unit.malla,unit.bloques[0].dia]),
  [[4,'A','2022',1],[5,'','2022',1],[4,'B','2022',2],[null,'',null,3],[null,'',null,4]]);
 const reference=parsed.unidades.at(-1);
 assert.equal(reference.nombre,'Aula 404');
 assert.equal(reference.tipo,'REFERENCIA_AULA');
 assert.equal(reference.docente_original,'');
 assert.deepEqual(reference.codigos,[]);
 assert.deepEqual(reference.alertas,[]);
 assert.equal(reference.bloques[0].aula_original,'404');
 assert.equal(parsed.unidades.at(-2).tipo,'CLASE');
 assert.deepEqual(parsed.unidades.map(u=>u.codigo),['AGG10','APG21','AGG10','','']);
});

test('lee el primer tramo compacto y respeta las combinaciones del ciclo X',async()=>{
 const {default:JSZip}=await import('jszip');
 const xmlns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 const cell=(text,merge='')=>'<w:tc><w:tcPr>'+merge+'</w:tcPr><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:tc>';
 const row=(...cells)=>'<w:tr>'+cells.join('')+'</w:tr>';
 const start='<w:vMerge w:val="restart"/>', continuation='<w:vMerge/>';
 const projects='Proyectos y Prospectiva Política', system='Sistema Político Peruano';
 const makeSchedule=async first=>{
  const table='<w:tbl>'+row(...['Horas','Lunes','Martes','Miércoles','Jueves','Viernes'].map(text=>cell(text)))+
   row(cell(first),cell(projects,start),cell(system,start),cell(projects,start),cell(system,start),cell(projects))+
   row(cell('15:00 - 16:00'),...Array.from({length:4},()=>cell('',continuation)),cell(''))+'</w:tbl>';
  const zip=new JSZip();
  zip.file('word/document.xml','<w:document xmlns:w="'+xmlns+'"><w:body><w:p><w:r><w:t>Ciclo: X</w:t></w:r></w:p>'+table+'</w:body></w:document>');
  return parseWordSchedule(await zip.generateAsync({type:'nodebuffer'}));
 };
 const parsed=await makeSchedule('14:00 -1500');
 const intervals=name=>parsed.unidades.find(u=>u.nombre===name).bloques.map(b=>[b.dia,b.inicio,b.fin]);
 assert.deepEqual(intervals(projects),[[1,14,16],[3,14,16],[5,14,15]]);
 assert.deepEqual(intervals(system),[[2,14,16],[4,14,16]]);
 const invalid=await makeSchedule('14:00 -1560');
 assert.ok(invalid.unidades.flatMap(u=>u.bloques).every(b=>b.duda_horario));
});

test('vincula el aula al encabezado de su cuadrícula y aplica el laboratorio de la ficha',async()=>{
 const {default:JSZip}=await import('jszip');
 const xmlns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 const p=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>';
 const table=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(text=>'<w:tc>'+p(text)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
 const grid=(...courses)=>table([['Horas','Lunes','Martes','Miércoles','Jueves','Viernes'],['14:00 a 15:00',...courses]]);
 const sheet=table([['N°','Código asignatura','Grupo','Asignatura','Aula','Docente/tutor'],
  ['1','AGG13','','Ofimática e Internet','Laboratorio Aula 201','Ing. Wilber Quispe Moscoso']]);
 const body=p('I SEMESTRE')+p('AULA N° 203')+grid('Ofimática e Internet','Historia del Perú','Tutoría')+sheet+
  p('X SEMESTRE')+p('AULA N.º 403')+grid('Sistema Político Peruano')+grid('Curso sin aula');
 const zip=new JSZip();
 zip.file('word/document.xml','<w:document xmlns:w="'+xmlns+'"><w:body>'+body+'</w:body></w:document>');
 const parsed=await parseWordSchedule(await zip.generateAsync({type:'nodebuffer'}));
 assert.deepEqual(parsed.unidades.map(u=>[u.ciclo,u.bloques[0].aula_original]),
  [[1,'Laboratorio 201'],[1,'203'],[1,''],[10,'403'],[10,'']]);
 assert.equal(parsed.unidades[0].docente_original,'Ing. Wilber Quispe Moscoso');
 assert.equal(parsed.unidades[0].docente_desde_ficha,true);
 assert.equal(parsed.unidades[2].docente_original,'');
});

test('lee tres códigos de una misma fila con saltos de línea en un curso regular',async()=>{
 const {default:JSZip}=await import('jszip');
 const p=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>';
 const table=rows=>'<w:tbl>'+rows.map(row=>'<w:tr>'+row.map(value=>
  '<w:tc>'+[value].flat().map(p).join('')+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
 const grid=table([['Horas','Lunes','Martes','Miércoles','Jueves','Viernes'],
  ['10:00 a 12:00','Taller de investigación','','','',''],
  ['12:00 a 13:00','','','Taller de investigación','','']]);
 const courses=table([['Código de asignatura','Nombre de la asignatura','Sección','Requisito'],
  [['EI901','/ EI902 /','EI','903'],'Taller de investigación','','EI800 / EI801']]);
 const zip=new JSZip();
 zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+
  '<w:body>'+p('CICLO: VI | Aula: 302')+grid+courses+'</w:body></w:document>');
 const parsed=await parseWordSchedule(await zip.generateAsync({type:'nodebuffer'}));
 assert.equal(parsed.unidades.length,1);
 const unit=parsed.unidades[0];
 assert.equal(unit.nombre,'Taller de investigación');
 assert.equal(unit.codigos_compartidos,true);
 assert.deepEqual(unit.codigos,['EI901','EI902','EI903']);
 assert.deepEqual(unit.bloques.map(b=>[b.dia,b.inicio,b.fin,b.aula_original]),[[1,10,12,'302'],[3,12,13,'302']]);
});
