import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesPermittedFusion as matches } from '../src/services/fusion-equivalences.js';
import { reportTeachers } from '../src/services/load-report-rows.js';

const permittedFusions=[{id:'AEI42/EI501',clave:'AEI42/EI501',escuela:'EIIB',cursos:[{codigo:'AEI42'},{codigo:'EI501'}]},{id:'AEI11/EI101/EI102',clave:'AEI11/EI101/EI102',escuela:'EIIB',cursos:[{codigo:'AEI11'},{codigo:'EI101'},{codigo:'EI102'}]}];
const matchesPermittedFusion=c=>matches(c,permittedFusions);
const courses = (codes, carrera='EIIB')=>codes.map(codigo=>({codigo,carrera}));
test('usa combinaciones completas del documento en su propia escuela',()=>{
  assert.equal(new Set(permittedFusions.map(item=>item.id)).size,permittedFusions.length);
  assert.ok(matchesPermittedFusion(courses(['EI501','AEI42'])));
  assert.ok(matchesPermittedFusion(courses(['EI101','AEI11','EI102'])));
  assert.equal(matchesPermittedFusion(courses(['EI101','AEI11'])),false);
  assert.equal(matchesPermittedFusion(courses(['EI501','AEI42'],'CPG')),false);
  assert.equal(matchesPermittedFusion(courses(['APG97','PGE12'],'CPG')),false);
});

test('muestra cada curso vinculado en el reporte y contabiliza la programación principal una vez',()=>{
  const combination=permittedFusions.find(item=>item.id==='AEI11/EI101/EI102');
  const teacher={id:'2',tipo:'CONTRATADO',asignaciones:[{id:'WORD-9',modalidad:'REGULAR',horas:5,
    ofertas:[{codigo:'AEI11',id:'9-1',nombre:'Cultura de crianza',creditos:3,ciclo:1}],
    fusion_programada:combination.cursos.map(item=>({...item,principal:item.codigo==='AEI11'}))}]};
  const [result]=reportTeachers([teacher],[]);
  assert.equal(result.total,5);
  assert.deepEqual(result.filas.map(row=>[row.codigo,row.horas,row.creditos,row.contabiliza]),[
    ['AEI11',5,3,true],['EI101',null,null,false],['EI102',null,null,false],
  ]);
});
