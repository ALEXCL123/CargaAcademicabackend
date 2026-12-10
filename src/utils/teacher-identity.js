export const teacherNameKey = (person) => {
  let name = [person.nombres,person.apellidos].filter(Boolean).join(' ') || person.nombre_completo || '';
  name = name.normalize('NFC').toLocaleLowerCase('es').trim().replace(/\s+/gu,' ');
  // Solo tratamientos al inicio y con separador: no altera nombres como Drago o Liceth.
  const treatment = /^(?:mg|lic|dr|dra)(?:\.\s*|\s+|$)/iu;
  while (treatment.test(name)) name = name.replace(treatment,'').trim();
  return name;
};

export const teacherDocumentKey = (person) => String(person.identificacion ?? person.documento_identidad ?? '')
  .normalize('NFC').replace(/\s+/gu,'').toLocaleUpperCase('es');

export const duplicateTeacher = (candidate,people,ownId) => {
  const document = teacherDocumentKey(candidate);
  const name = teacherNameKey(candidate);
  return people.find(person => String(person.id)!==String(ownId)
    && (document ? teacherDocumentKey(person)===document : Boolean(name) && teacherNameKey(person)===name));
};
