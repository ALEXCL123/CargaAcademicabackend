import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanExternalStaffSnapshot } from '../src/services/external-staff-snapshot.js';

test('eliminar un externo libera sus ofertas y limpia participaciones históricas sin quitar clases ajenas',()=>{
  const otherClass={id:'b',horas:2,docente_periodo_id:'other-profile',jp_ids:['external-profile']};
  const view={periodo:{carga_completa:true},ofertas:[{id:'offer-a',codigo:'A',asignacion_id:'a'},{id:'offer-b',codigo:'B',asignacion_id:'b'}],
    docentes:[{id:'external-profile',docente_id:'external'},{id:'other-profile',docente_id:'other',asignaciones:[otherClass],cursos_jp:[]}],
    asignaciones:[{id:'a',horas:2},otherClass],pendientes:[],avisos:[],grupos:[],sesiones:[
      {id:'sa',asignacion_id:'a',tipo:'CLASE',inicio:7,fin:9,docentes:['external']},
      {id:'sb',asignacion_id:'b',tipo:'CLASE',inicio:9,fin:11,docentes:['other','external']},
    ]};
  const snapshot={horario:structuredClone(view),carga:structuredClone({...view,sesiones:undefined})};
  const impact={docente:{id:'external'},fichas:[{id:'external-profile'}],asignaciones:[{id:'a'}],bloques:[{id:'sa'}]};
  cleanExternalStaffSnapshot(snapshot,impact);
  for(const current of [snapshot.horario,snapshot.carga]) {
    assert.equal(current.ofertas.length,2);
    assert.equal(current.ofertas[0].asignacion_id,null);
    assert.equal(current.ofertas[1].asignacion_id,'b');
    assert.deepEqual(current.docentes.map(d=>d.docente_id),['other']);
    assert.deepEqual(current.asignaciones[0].jp_ids,[]);
    assert.deepEqual(current.docentes[0].asignaciones[0].jp_ids,[]);
  }
  assert.deepEqual(snapshot.horario.sesiones.map(s=>s.id),['sb']);
  assert.deepEqual(snapshot.horario.sesiones[0].docentes,['other']);
  assert.equal(snapshot.horario.avance.sinAsignar,1);
});
