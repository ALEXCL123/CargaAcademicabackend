import { duplicateTeacher, teacherDocumentKey, teacherNameKey } from '../utils/teacher-identity.js';
import { conflict, idOf, invalid, localDepartmentId, rows } from './database.js';

export const assertUniqueTeacher = async (person,ownId,tx) => {
  const people = await rows(`SELECT id,nombres,apellidos,nombre_completo,documento_identidad FROM public.docente
    WHERE id IS DISTINCT FROM $1::bigint`,[ownId ? idOf(ownId) : null],tx);
  // Incluye todos los departamentos y los registros inactivos. El guardado llama
  // esta comprobación dentro de atomic(), bajo el bloqueo transaccional común.
  if (duplicateTeacher(person,people,ownId)) conflict('El docente ya existe');
};

export const reusableTeacher = async (person,departmentId,tx) => {
  const home=await localDepartmentId(tx);
  const people=await rows(`SELECT id,nombres,apellidos,nombre_completo,documento_identidad identificacion,
    departamento_id,activo FROM public.docente
    WHERE ($1::bigint IS NULL AND (departamento_id IS NULL OR departamento_id=$2))
       OR (departamento_id=$1 AND departamento_id IS DISTINCT FROM $2
           AND EXISTS (SELECT 1 FROM public.departamento_academico WHERE id=$1 AND activo))`,[departmentId,home],tx);
  const document=teacherDocumentKey(person), name=teacherNameKey(person);
  const matches=people.filter(candidate => document ? teacherDocumentKey(candidate)===document
    : Boolean(name) && teacherNameKey(candidate)===name);
  if(matches.length>1) conflict('Hay varias fichas con ese nombre. Indica el DNI o abre la ficha del docente.');
  const match=matches[0];
  if(match && !match.activo) conflict('La ficha del docente está inactiva. Reactívala desde su registro.');
  return match;
};

export const checkTeacherIdentity = async (body) => {
  if (!body || !['nombres','apellidos','nombre_completo','identificacion'].every(key =>
    body[key]==null || typeof body[key]==='string')) invalid('Revisa los datos del docente.');
  if (![body.nombres,body.nombre_completo].some(value => value?.trim())) invalid('Ingresa los nombres del docente.');
  if (!body.id && body.reutilizar_existente===true && await reusableTeacher(body,null)) return { disponible:true };
  await assertUniqueTeacher(body,body.id);
  return { disponible:true };
};
