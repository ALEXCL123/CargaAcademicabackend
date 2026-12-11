import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import ExcelJS from 'exceljs';
import {atomic,invalid,periodOf,rows} from './database.js';
import {courseOfferState,saveCourseInTransaction} from './catalog.service.js';
export const romanCycles=['','I','II','III','IV','V','VI','VII','VIII','IX','X'];
const key=value=>String(value??'').normalize('NFC').trim().toLocaleLowerCase('es').replace(/\s+/g,' ');
export const readCourseFile=async path=>{
 if(extname(path).toLowerCase()==='.json') {const data=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));if(!Array.isArray(data)) invalid('El JSON debe contener una lista.');return data;}
 if(extname(path).toLowerCase()!=='.csv') invalid('Usa un archivo JSON o CSV.');
 const book=new ExcelJS.Workbook();const sheet=await book.csv.readFile(path,{map:v=>v});
 const headers=sheet.getRow(1).values.slice(1).map(v=>String(v).replace(/^\uFEFF/,''));
 return (sheet.getRows(2,sheet.rowCount-1)??[]).map(row=>Object.fromEntries(headers.map((h,i)=>[h,row.getCell(i+1).value])));
};
export const normalizeCourse=raw=>{
 const integer=(value,field)=>{if(!/^\d+$/.test(String(value))||!Number.isSafeInteger(Number(value)))invalid(field+': debe ser un entero.');return Number(value);};
 const ciclo=romanCycles.indexOf(String(raw.ciclo).trim().toUpperCase());
 if(ciclo<1) invalid('Ciclo inválido: '+raw.ciclo);
 const record={codigo:String(raw.codigo??'').trim(),ciclo,nombre:String(raw.nombre??'').trim(),escuela_profesional:String(raw.escuela_profesional??'').trim(),
  plan:String(raw.malla??'').trim(),creditos:integer(raw.creditos,'Créditos'),teoria:integer(raw.horas_teoria,'Teoría'),practica:integer(raw.horas_practica,'Práctica'),laboratorio:integer(raw.horas_laboratorio,'Laboratorio')};
 if(!record.codigo||!record.nombre||!record.escuela_profesional||!record.plan)invalid('Completa código, nombre, escuela y malla.');
 if(![true,'true','True'].includes(raw.no_aplica_laboratorio)||record.laboratorio!==0)invalid('Este archivo debe indicar laboratorio no aplicable, con valor 0.');
 return record;
};
export const importCourses=(source,{periodId,dryRun=false}={})=>atomic(async tx=>{
 const records=source.map(normalizeCourse),seen=new Set();
 const careers=await rows('SELECT id,codigo,nombre FROM public.carrera WHERE activa',[],tx);
 const result={total:records.length,insertados:[],existentes:[],diferencias:[],simulacion:dryRun,periodo:periodId?await periodOf(periodId,tx,true):null};
 for(const record of records){
  const identity=[key(record.escuela_profesional),key(record.plan),key(record.codigo)].join('|');
  if(seen.has(identity))invalid('Código repetido en el archivo para la misma escuela y malla: '+record.codigo);seen.add(identity);
  const matches=careers.filter(c=>key(c.nombre)===key(record.escuela_profesional)||key(c.codigo)===key(record.escuela_profesional));
  if(matches.length!==1)invalid('No se identificó una escuela única: '+record.escuela_profesional);
  const career=matches[0];
  const plans=await rows('SELECT id FROM public.plan_estudio WHERE carrera_id=$1 AND (lower(btrim(codigo))=lower($2) OR lower(btrim(nombre))=lower($2))',[career.id,record.plan],tx);
  if(plans.length>1)invalid('Malla ambigua para '+record.escuela_profesional+': '+record.plan);
  const source=periodId?'asignatura_semestral':'asignatura';
  const current=plans.length?await rows(`SELECT id,plan_id,activa activo,codigo,nombre,ciclo,creditos,horas_teoria teoria,
    horas_practica practica,horas_laboratorio laboratorio,horas_computables horas FROM public.${source}
    WHERE plan_id=$1 AND upper(codigo)=upper($2)${periodId?' AND periodo_id=$3':''}`,
    [plans[0].id,record.codigo,...(periodId?[periodId]:[])],tx):[];
  const info={escuela:career.nombre,malla:record.plan,codigo:record.codigo};
  if(current.length>1){result.diferencias.push({...info,motivo:'Hay varios registros del mismo código en la malla.',ids:current.map(c=>c.id)});continue;}
  if(current.length){
   const old=current[0],diff={};for(const field of ['codigo','nombre','ciclo','creditos','teoria','practica','laboratorio']){
    const value=['codigo','nombre'].includes(field)?old[field]:old[field]==null?null:Number(old[field]);
    if(value!==record[field])diff[field]={actual:field==='ciclo'?romanCycles[value]??value:value,archivo:field==='ciclo'?romanCycles[record[field]]:record[field]};
   }
   if(Number(old.horas)!==record.teoria+record.practica+record.laboratorio)diff.horas={actual:old.horas,archivo:record.teoria+record.practica+record.laboratorio};
   if(Object.keys(diff).length){result.diferencias.push({...info,id:old.id,campos:diff});continue;}
   if(periodId&&!dryRun&&old.activo)await courseOfferState(periodId,old,true,tx);
   result.existentes.push({...info,id:old.id});continue;
  }
  const saved=dryRun?{}:await saveCourseInTransaction({...record,carrera_id:career.id,periodo_id:periodId,ofertada:Boolean(periodId)},null,tx);
  result.insertados.push({...info,id:saved.id});
 }
 return result;
});
