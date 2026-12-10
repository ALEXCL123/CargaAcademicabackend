import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportTeachers } from '../src/services/load-report-rows.js';

const base={id:'157',codigo:'PGE12',nombre:'Política Exterior Peruana',creditos:3};
const partner={id:'135',codigo:'APG97',nombre:'Política Exterior Peruana',creditos:3};
const fusion={nombre:'Fusión PGE12 / APG97',cursos:[partner,base]};
const teacher=(id,asignaciones)=>({id,nombre_completo:id,tipo:'NOMBRADO',asignaciones});
const regular=(course,id,section='')=>({ id,modalidad:'REGULAR',horas:4,
 ofertas:[{id,asignatura_id:course.id,codigo:course.codigo,nombre:course.nombre,creditos:course.creditos,ciclo:9,seccion:section}] });

test('el curso base registrado conserva las horas y el fusionado se muestra una vez debajo',()=>{
 const directed={id:'DIRIGIDO-1',modalidad:'DIRIGIDO',horas_semanales:2,
  ofertas:[{id:'directed',codigo:'PG706',nombre:'Gobierno Regional y Local'}]};
 const [baseTeacher,otherTeacher]=reportTeachers([
  teacher('a',[regular(base,'base'),directed]),
  teacher('b',[regular(partner,'same-section'),regular(partner,'other-section','B')]),
 ],[fusion]);
 assert.deepEqual(baseTeacher.filas.map(r=>[r.codigo,r.grupo,r.horas,r.creditos]),[
  ['PGE12','IX',4,3],['APG97','FUSIÓN PGE12',null,null],['PG706','DIRIGIDO',2,null],
 ]);
 assert.equal(baseTeacher.total,6);
 assert.deepEqual(otherTeacher.filas.map(r=>[r.key,r.horas]),[['other-section-other-section',4]]);
});

test('una fusión espera a que el curso base esté en la carga',()=>{
 const [report]=reportTeachers([teacher('a',[regular(partner,'standalone')])],[fusion]);
 assert.equal(report.filas.length,1);
 assert.equal(report.filas[0].horas,4);
 assert.equal(report.filas[0].codigo,'APG97');
});
