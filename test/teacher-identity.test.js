import assert from 'node:assert/strict';
import { test } from 'node:test';
import { duplicateTeacher, teacherDocumentKey, teacherNameKey } from '../src/utils/teacher-identity.js';

test('identidad sin DNI ignora tratamientos, mayúsculas y espacios; no confunde nombres',()=>{
  const original={id:'1',nombres:'Mg. Luis',apellidos:'Pérez Quispe',activo:false};
  for (const nombres of ['  LUIS  ','Lic. Luis','Dr.Luis','Dra. Mg. Luis']) {
    assert.equal(duplicateTeacher({nombres,apellidos:'  PÉREZ    QUISPE '},[original])?.id,'1');
  }
  assert.equal(teacherNameKey({nombre_completo:'  DRA.  Luis Pérez Quispe  '}),'luis pérez quispe');
  assert.equal(teacherNameKey({nombres:'Drago',apellidos:'Liceth'}),'drago liceth');
  assert.equal(teacherNameKey({nombres:'Mg. Lía',apellidos:'Peña'}),teacherNameKey({nombres:'Lía',apellidos:'Peña'}));
  assert.equal(duplicateTeacher({nombres:'Luis',apellidos:'Pérez Quispe'},[original],'1'),undefined);
  assert.equal(duplicateTeacher({nombres:'Luis',apellidos:'Pérez Otros'},[original]),undefined);
});

test('DNI conserva ceros iniciales; compara también inactivos y permite homónimos con distinto DNI',()=>{
  const person={id:'7',nombres:'Luis',apellidos:'Pérez',documento_identidad:' 0011 2233 ',activo:false};
  assert.equal(teacherDocumentKey(person),'00112233');
  assert.equal(duplicateTeacher({identificacion:'00112233',nombres:'Otra'},[person])?.id,'7');
  assert.equal(duplicateTeacher({identificacion:'00224466',nombres:'Luis',apellidos:'Pérez'},[person]),undefined);
  assert.equal(duplicateTeacher({nombres:'Lic. Luis',apellidos:'Pérez'},[person])?.id,'7');
});
