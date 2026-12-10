import db from '../src/config/db.js';

const label=process.argv[2]??'2026-II';
const match=/^(\d{4})-(I|II)$/.exec(label);
if(!match)throw new Error('Usa el formato AAAA-I o AAAA-II.');
const [year,number]=[Number(match[1]),match[2]];
const quote=name=>'"'+String(name).replaceAll('"','""')+'"';
try{
 const numericNumber=number==='I'?'1':'2';
 const [periods]=await db.query(`SELECT id,anio,numero,estado,horario_estado FROM public.periodo_academico
  WHERE anio=$1 AND upper(numero::text) IN ($2,$3) ORDER BY id`,{bind:[year,number,numericNumber]});
 const verifyRemoved=process.argv[3]==='--verify-removed';
 if(verifyRemoved){
  const oldId=process.argv[4];
  if(!/^[1-9][0-9]*$/.test(String(oldId)))throw new Error('Indica el ID anterior del período eliminado.');
  if(periods.length)throw new Error(`El período ${label} todavía existe.`);
  const [tables]=await db.query(`SELECT table_name FROM information_schema.columns
   WHERE table_schema='public' AND column_name='periodo_id' ORDER BY table_name`);
  const leftovers=[];
  for(const {table_name}of tables){
   const [rows]=await db.query(`SELECT count(*)::int total FROM public.${quote(table_name)} WHERE periodo_id=$1`,{bind:[oldId]});
   if(rows[0].total)leftovers.push({table:table_name,count:rows[0].total});
  }
  const [globalCounts]=await db.query(`SELECT
   (SELECT count(*)::int FROM public.usuario) usuarios,
   (SELECT count(*)::int FROM public.docente) docentes,
   (SELECT count(*)::int FROM public.asignatura) asignaturas,
   (SELECT count(*)::int FROM public.carrera) carreras,
   (SELECT count(*)::int FROM public.departamento_academico) departamentos,
   (SELECT count(*)::int FROM public.ambiente) ambientes,
   (SELECT count(*)::int FROM public.documento) documentos`);
  const [otherPeriods]=await db.query('SELECT id,nombre FROM public.periodo_academico ORDER BY id');
  if(leftovers.length)throw new Error('Quedan filas vinculadas al ID eliminado: '+JSON.stringify(leftovers));
  process.stdout.write(JSON.stringify({periodo:label,existe:false,filas_dependientes_restantes:leftovers,
   datos_globales:globalCounts[0],periodos_conservados:otherPeriods},null,2)+'\n');
  }else{
 if(periods.length!==1)throw new Error(`Se esperaba un único período ${label}; se encontraron ${periods.length}: ${JSON.stringify(periods)}.`);
 const period=periods[0],id=period.id;
 const [tables]=await db.query(`SELECT table_name FROM information_schema.columns
  WHERE table_schema='public' AND column_name='periodo_id' ORDER BY table_name`);
 const counts=[];
 for(const {table_name}of tables){
  const [rows]=await db.query(`SELECT count(*)::int total FROM public.${quote(table_name)} WHERE periodo_id=$1`,{bind:[id]});
  if(rows[0].total)counts.push({table:table_name,count:rows[0].total});
 }
 const [globalCounts]=await db.query(`SELECT
  (SELECT count(*)::int FROM public.usuario) usuarios,
  (SELECT count(*)::int FROM public.docente) docentes,
  (SELECT count(*)::int FROM public.asignatura) asignaturas,
  (SELECT count(*)::int FROM public.carrera) carreras,
  (SELECT count(*)::int FROM public.departamento_academico) departamentos,
  (SELECT count(*)::int FROM public.documento) documentos`);
 const [otherPeriods]=await db.query(`SELECT id,anio,numero,estado,horario_estado FROM public.periodo_academico
  WHERE id<>$1 ORDER BY anio,numero`,{bind:[id]});
 const [foreignKeys]=await db.query(`SELECT child.relname hijo,parent.relname padre,c.conname,
   CASE c.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE'
    WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END al_eliminar,
   pg_get_constraintdef(c.oid) definicion
  FROM pg_constraint c JOIN pg_class child ON child.oid=c.conrelid
  JOIN pg_namespace cn ON cn.oid=child.relnamespace JOIN pg_class parent ON parent.oid=c.confrelid
  JOIN pg_namespace pn ON pn.oid=parent.relnamespace
  WHERE c.contype='f' AND cn.nspname='public' AND pn.nspname='public'
   AND (child.relname IN (SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='periodo_id')
    OR parent.relname IN (SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='periodo_id'))
  ORDER BY child.relname,parent.relname`);
   process.stdout.write(JSON.stringify({period,targetCounts:counts,globalCounts:globalCounts[0],otherPeriods,foreignKeys},null,2)+'\n');
  }
}finally{await db.close();}
