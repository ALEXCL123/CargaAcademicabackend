import assert from 'node:assert/strict';
import { test } from 'node:test';
import { integerCredits } from '../src/utils/credits.js';

test('créditos: acepta enteros y elimina solo ceros decimales',()=>{
  for (const value of [4,'4','4.00','4,00']) assert.equal(integerCredits(value),4);
  assert.equal(integerCredits(0),0);
  assert.equal(integerCredits(null),null);
});
test('créditos: rechaza fracciones, negativos y valores fuera de rango sin redondear',()=>{
  for (const value of [3.96,'3,96','3.50',-1,1000,NaN,Infinity,true,'texto']) {
    assert.throws(()=>integerCredits(value),error=>error.status===422 && /entero/.test(error.message));
  }
});
