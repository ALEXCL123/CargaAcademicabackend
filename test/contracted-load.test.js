import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractedLoad } from '../src/services/contracted-load.js';

test('clasifica la carga frente a los límites de la ficha semestral', () => {
  for (const [jornada, cases] of [
    [16, [[0,'SIN_CARGA'],[6,'INSUFICIENTE'],[8,'VALIDA'],[10,'VALIDA'],[12,'VALIDA'],[16,'COMPLETA'],[18,'SOBRECARGA']]],
    [9, [[4,'INSUFICIENTE'],[4.5,'VALIDA'],[5,'VALIDA'],[9,'COMPLETA'],[10,'SOBRECARGA']]],
    [24, [[11,'INSUFICIENTE'],[12,'VALIDA'],[23,'VALIDA'],[24,'COMPLETA'],[25,'SOBRECARGA']]],
  ]) {
    for (const [hours, state] of cases) {
      const actual = contractedLoad({ tipo: 'CONTRATADO', jornada }, hours);
      assert.equal(actual.minimo, jornada / 2);
      assert.equal(actual.maximo, jornada);
      assert.equal(actual.estado_carga, state);
      assert.equal(actual.admite_asignacion, hours <= jornada);
    }
  }
});

test('la proyección permite cargas parciales y usa el saldo hasta el máximo', () => {
  const teacher = { tipo: 'CONTRATADO', jornada: '16' };
  assert.equal(contractedLoad(teacher, 0, 6).admite_asignacion, true);
  assert.equal(contractedLoad(teacher, 8, 4).admite_asignacion, true);
  assert.equal(contractedLoad(teacher, 12, 4).admite_asignacion, true);
  assert.equal(contractedLoad(teacher, 12, 4).horas_disponibles, 4);
  assert.equal(contractedLoad(teacher, 12, 6).admite_asignacion, false);
  for (const tipo of ['NOMBRADO', 'JP', 'EXTERNO']) {
    assert.equal(contractedLoad({ tipo, jornada: 16 }, 18), null);
  }
});

test('usa la condición contractual cuando la jornada guardada ya es lectiva', () => {
  for (const [condicion, jornada, minimum, maximum] of [
    ['C 32 Hrs', 16, 16, 32],
    ['c 16 hrs.', 8, 8, 16],
    ['C 24 horas', null, 12, 24],
  ]) {
    const teacher = { tipo: 'CONTRATADO', condicion, jornada };
    const load = contractedLoad(teacher, minimum, maximum - minimum);
    assert.equal(load.minimo, minimum);
    assert.equal(load.maximo, maximum);
    assert.equal(load.estado_carga, 'VALIDA');
    assert.equal(load.admite_asignacion, true);
    assert.equal(contractedLoad(teacher, maximum).estado_carga, 'COMPLETA');
    assert.equal(contractedLoad(teacher, maximum, 1).admite_asignacion, false);
  }
  assert.equal(contractedLoad({ tipo: 'CONTRATADO', condicion: 'C', jornada: null }, 0), null);
});
