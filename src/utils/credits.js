import { HttpError } from './HttpError.js';

export const integerCredits = (value) => {
  if (value == null || value === '') return null;
  const text=String(value).trim().replace(',', '.');
  const number=Number(text);
  if (!['number','string'].includes(typeof value) || !/^\d+(?:\.0+)?$/.test(text)
    || !Number.isSafeInteger(number) || number<0 || number>999) {
    throw new HttpError(422,'INVALID_DATA','Los créditos deben ser un número entero entre 0 y 999. Corrige el valor; no se redondea automáticamente.');
  }
  return number;
};
