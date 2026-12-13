import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hasConfirmedRoom,roomsMatch,overlaps,scheduleConflicts} from '../src/services/imported-schedule.rules.js';

test('PPP no genera cruces de docente, grupo ni aula en ninguna dirección',()=>{
 const regular={id:'1',dia:1,inicio:7,fin:9,materia_tipo:'CLASE',materia_nombre:'Curso regular',docentes:['9'],grupos:['4'],ambiente_id:'3'};
 for(const materia_nombre of ['P.P.P. Docente', 'Práctica preprofesional', 'Prácticas pre-profesionales']){
  const ppp={...regular,id:'2',materia_nombre};
  assert.deepEqual(scheduleConflicts([regular,ppp]),[]);
  assert.deepEqual(scheduleConflicts([ppp,regular]),[]);
 }
 assert.deepEqual(scheduleConflicts([regular,{...regular,id:'2'}])[0].recursos.map(({tipo})=>tipo),['DOCENTE','GRUPO','AULA']);
});

test('detecta el mismo ambiente por código o número y mantiene aulas diferentes',()=>{
 assert.equal(roomsMatch('Aula 301','301'),true);
 assert.equal(roomsMatch('A-301','Ambiente 301'),true);
 assert.equal(roomsMatch('301','302'),false);
});

test('detecta cruces entre docentes, grupos y aulas y no marca horarios consecutivos',()=>{
 const sessions=[
  {id:'1',dia:1,inicio:7,fin:9,docentes:['10'],grupos:['20'],ambiente_id:'30'},
  {id:'2',dia:1,inicio:8,fin:10,docentes:['10'],grupos:['21'],ambiente_id:'31'},
  {id:'3',dia:1,inicio:8,fin:10,docentes:['11'],grupos:['20'],ambiente_id:'31'},
  {id:'4',dia:1,inicio:10,fin:11,docentes:['10'],grupos:['22'],ambiente_id:'32'},
 ];
 assert.equal(overlaps(sessions[0],sessions[3]),false);
 const conflicts=scheduleConflicts(sessions);
 assert.equal(conflicts.length,3);
 assert.deepEqual(conflicts.map(item=>item.recursos.map(resource=>resource.tipo)),[['DOCENTE'],['GRUPO'],['AULA']]);
});

test('detecta cruces de aula usando el texto original del Word sin requerir catálogo',()=>{
 const conflicts=scheduleConflicts([
  {id:'word-1',dia:2,inicio:8,fin:10,docentes:[],grupos:['I:1'],aula_referencia:'Aula 303'},
  {id:'word-2',dia:2,inicio:9,fin:11,docentes:[],grupos:['I:2'],aula_referencia:'303'},
 ]);
 assert.equal(conflicts.length,1);
 assert.equal(conflicts[0].recursos[0].tipo,'AULA');
});

test('permite clases del mismo grupo en aulas distintas y mantiene los cruces de docente o aula',()=>{
 const left={id:'1',codigo:'APG87',dia:2,inicio:14,fin:16,materia_tipo:'CLASE',grupos:['I:227'],
  docentes:['1'],aula_referencia:'404'};
 const right={...left,id:'2',codigo:'APG88',docentes:['2'],aula_referencia:'305'};
 assert.deepEqual(scheduleConflicts([left,right]),[]);
 const sameTeacher=scheduleConflicts([left,{...right,docentes:['1']}]);
 assert.deepEqual(sameTeacher[0].recursos.map(resource=>resource.tipo),['DOCENTE']);
 const sameRoom=scheduleConflicts([left,{...right,aula_referencia:'Aula 404'}]);
 assert.deepEqual(sameRoom[0].recursos.map(resource=>resource.tipo),['GRUPO','AULA']);
});

test('un aula sin confirmar conserva el cruce de grupo, incluso entre electivos',()=>{
 const left={id:'1',codigo:'APG77',dia:4,inicio:11,fin:13,materia_tipo:'CLASE',grupos:['I:7'],
  aula_referencia:'305',electivas_paralelas:'9:7|electivo|'};
 const right={...left,id:'2',codigo:'APG78'};
 for(const aula_referencia of ['',null,'Aula por verificar','  Aula  no indicada  ']){
  const pending={...right,aula_referencia};
  assert.equal(hasConfirmedRoom(pending),false);
  assert.deepEqual(scheduleConflicts([left,pending])[0].recursos.map(resource=>resource.tipo),['GRUPO']);
 }
 assert.deepEqual(scheduleConflicts([left,{...right,aula_referencia:'306'}]),[]);
});

test('detecta aulas de catálogo y preserva la revisión de las tutorías',()=>{
 const left={id:'1',dia:3,inicio:10,fin:12,materia_tipo:'CLASE',grupos:['I:9'],ambiente_id:'220'};
 const right={...left,id:'2',ambiente_id:'221'};
 assert.deepEqual(scheduleConflicts([left,right]),[]);
 const tutoring=scheduleConflicts([left,{...right,materia_tipo:'TUTORIA'}]);
 assert.deepEqual(tutoring[0].recursos.map(resource=>resource.tipo),['GRUPO']);
 const sameRoom=scheduleConflicts([left,{...right,ambiente_id:'220'}]);
 assert.deepEqual(sameRoom[0].recursos.map(resource=>resource.tipo),['GRUPO','AULA']);
});
