const hours=value=>{
  if(typeof value==='number')return value;
  const [hour='0',minute='0']=String(value??'').split(':');
  return Number(hour)+Number(minute)/60;
};
const asSet=value=>new Set((Array.isArray(value)?value:[]).map(String));

export const roomsMatch=(left,right)=>{
  const key=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\b(aula|ambiente|salon|salón)\b/gu,'').replace(/[^\p{L}\p{N}]+/gu,'');
  const a=key(left),b=key(right);
  if(!a||!b)return false;
  if(a===b)return true;
  const digits=value=>value.match(/\d+/g)?.join('')??'';
  return Boolean(digits(a)&&digits(a)===digits(b));
};

const roomReference=value=>{
  const label=String(value??'').trim();
  const key=label.normalize('NFD').replace(/\p{M}/gu,'').replace(/\s+/g,' ').toLowerCase();
  return /^(?:aula )?(?:por verificar|pendiente|no indicada|sin confirmar)$|^sin aula$/.test(key)?'':label;
};
const roomLabel=slot=>roomReference(slot.aula_referencia)||roomReference(slot.aula_nombre);
export const hasConfirmedRoom=slot=>slot.ambiente_id!=null||Boolean(roomLabel(slot));

export const overlaps=(left,right)=>left.dia===right.dia&&hours(left.inicio??left.hora_inicio)<hours(right.fin??right.hora_fin)
  &&hours(left.fin??left.hora_fin)>hours(right.inicio??right.hora_inicio);

export const isPracticeBlock=slot=>slot.materia_tipo==='CLASE'&&
  /\b(?:p\s*p\s*p|practicas?\s+pre\s*profesional(?:es)?)\b/u.test(String(slot.materia_nombre??'')
    .normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' '));

export const scheduleConflicts=(sessions,matterId)=>{
  const regular=sessions.filter(slot=>!isPracticeBlock(slot));
  const conflicts=[];
  for(let i=0;i<regular.length;i++)for(let j=i+1;j<regular.length;j++){
    const a=regular[i],b=regular[j];
    if(matterId!=null&&a.materia_importada_id!==matterId&&b.materia_importada_id!==matterId)continue;
    if(String(a.id)===String(b.id)||!overlaps(a,b))continue;
    const resources=[];
    const teachers=asSet(a.docentes??(a.docente_id?[a.docente_id]:[]));
    const sharedTeacher=[...asSet(b.docentes??(b.docente_id?[b.docente_id]:[]))].find(id=>teachers.has(id));
    if(sharedTeacher)resources.push({tipo:'DOCENTE',id:sharedTeacher,nombre:a.docente_nombre??b.docente_nombre});
    const groups=asSet(a.grupos??(a.grupo_id?[a.grupo_id]:[]));
    const sharedGroup=[...asSet(b.grupos??(b.grupo_id?[b.grupo_id]:[]))].find(id=>groups.has(id));
    const leftRoom=roomLabel(a),rightRoom=roomLabel(b);
    const sharedRoom=(a.ambiente_id!=null&&b.ambiente_id!=null&&String(a.ambiente_id)===String(b.ambiente_id))||
      roomsMatch(leftRoom,rightRoom);
    const parallelClasses=a.materia_tipo==='CLASE'&&b.materia_tipo==='CLASE'&&
      hasConfirmedRoom(a)&&hasConfirmedRoom(b)&&!sharedRoom;
    if(sharedGroup&&!parallelClasses)resources.push({tipo:'GRUPO',id:sharedGroup,nombre:a.grupo_nombre??b.grupo_nombre});
    if(sharedRoom)
      resources.push({tipo:'AULA',id:String(a.ambiente_id??b.ambiente_id??(leftRoom||rightRoom)),
        nombre:a.aula_nombre||b.aula_nombre||leftRoom||rightRoom});
    if(resources.length)conflicts.push({izquierda:a,derecha:b,recursos:resources});
  }
  return conflicts;
};
