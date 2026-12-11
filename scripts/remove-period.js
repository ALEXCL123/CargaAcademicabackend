import { pathToFileURL } from 'node:url';
import db from '../src/config/db.js';

const sqlRows=async(sql,bind=[],transaction)=> (await db.query(sql,{bind,transaction}))[0];
const quote=name=>'"'+String(name).replaceAll('"','""')+'"';
const globals=async transaction=> (await sqlRows(`SELECT
 (SELECT count(*)::int FROM public.usuario) usuarios,
 (SELECT count(*)::int FROM public.docente) docentes,
 (SELECT count(*)::int FROM public.asignatura) asignaturas,
 (SELECT count(*)::int FROM public.carrera) carreras,
 (SELECT count(*)::int FROM public.departamento_academico) departamentos,
 (SELECT count(*)::int FROM public.ambiente) ambientes,
 (SELECT count(*)::int FROM public.documento) documentos`,[],transaction))[0];
const countPeriodTables=async(id,transaction)=>{
 const tables=await sqlRows(`SELECT table_name FROM information_schema.columns
  WHERE table_schema='public' AND column_name='periodo_id' ORDER BY table_name`,[],transaction);
 const result=[];
 for(const {table_name}of tables){
  const [row]=await sqlRows(`SELECT count(*)::int total FROM public.${quote(table_name)} WHERE periodo_id=$1`,[id],transaction);
  if(row.total)result.push({table:table_name,count:row.total});
 }
 return result;
};
const unscopedReferences=async transaction=>sqlRows(`SELECT child.relname tabla_hija,parent.relname tabla_padre,c.conname,
  CASE c.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE'
   WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END al_eliminar
 FROM pg_constraint c JOIN pg_class child ON child.oid=c.conrelid JOIN pg_namespace cn ON cn.oid=child.relnamespace
 JOIN pg_class parent ON parent.oid=c.confrelid JOIN pg_namespace pn ON pn.oid=parent.relnamespace
 WHERE c.contype='f' AND cn.nspname='public' AND pn.nspname='public'
  AND parent.relname IN (SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='periodo_id')
  AND child.relname NOT IN (SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='periodo_id')
 ORDER BY child.relname`,[],transaction);

export const removeAcademicPeriod=async(label='2026-II',{execute=false}={})=>{
 if(label!=='2026-II')throw new Error('Esta operación de limpieza está limitada al período 2026-II.');
 return db.transaction(async transaction=>{
  await sqlRows('SELECT pg_advisory_xact_lock(4071322)',[],transaction);
  const [period]=await sqlRows(`SELECT id,anio,numero,nombre,estado,horario_estado FROM public.periodo_academico
   WHERE anio=2026 AND numero=2 FOR UPDATE`,[],transaction);
  if(!period)throw new Error('No existe el período 2026-II.');
  const [globalBefore]=[await globals(transaction)];
  const otherPeriods=await sqlRows('SELECT id,nombre FROM public.periodo_academico WHERE id<>$1 ORDER BY id',[period.id],transaction);
  const countsBefore=await countPeriodTables(period.id,transaction);
  const unscoped=await unscopedReferences(transaction);
  const unsafe=unscoped.filter(item=>item.al_eliminar!=='CASCADE');
  if(unsafe.length)throw new Error('Hay relaciones dependientes sin periodo_id que requieren revisión manual: '+JSON.stringify(unsafe));
  if(!execute)return {ejecutado:false,periodo:period,conteos:countsBefore,relaciones_sin_periodo:unscoped,
    datos_globales_conservados:globalBefore,otros_periodos:otherPeriods};

  const imports=await sqlRows('SELECT id FROM public.horario_importacion WHERE periodo_id=$1 ORDER BY id',[period.id],transaction);
  for(const item of imports){
   await sqlRows("SELECT set_config('app.delete_word_import_id',$1,true)",[String(item.id)],transaction);
   const [state]=await sqlRows('SELECT horario_estado FROM public.periodo_academico WHERE id=$1',[period.id],transaction);
   if(state.horario_estado==='FINALIZADO'){
    await sqlRows("UPDATE public.periodo_academico SET horario_estado='REVISION',carga_completa=false,carga_generada_en=NULL WHERE id=$1",[period.id],transaction);
   }
   await sqlRows(`DELETE FROM public.sesion_horario WHERE materia_importada_id IN
    (SELECT id FROM public.horario_materia WHERE importacion_id=$1)`,[item.id],transaction);
   await sqlRows(`DELETE FROM public.carga_horario_generada WHERE materia_importada_id IN
    (SELECT id FROM public.horario_materia WHERE importacion_id=$1)`,[item.id],transaction);
   await sqlRows(`DELETE FROM public.horario_materia_oferta WHERE materia_id IN
    (SELECT id FROM public.horario_materia WHERE importacion_id=$1)`,[item.id],transaction);
   await sqlRows('DELETE FROM public.horario_materia WHERE importacion_id=$1',[item.id],transaction);
  }
  await sqlRows('DELETE FROM public.horario_asignatura_importada WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.horario_grupo_importado WHERE periodo_id=$1',[period.id],transaction);
  for(const item of imports){
   await sqlRows("SELECT set_config('app.delete_word_import_id',$1,true)",[String(item.id)],transaction);
   await sqlRows('DELETE FROM public.horario_importacion WHERE id=$1 AND periodo_id=$2',[item.id,period.id],transaction);
  }
  await sqlRows('DELETE FROM public.carga_horario_generada WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.sesion_horario WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.asignacion_carga WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.fusion WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.documento_horario WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.revision_nota WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.revision_requisito WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.oferta_curso WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.grupo_academico WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.curso_dirigido WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.docente_periodo WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.periodo_asignatura_registro WHERE periodo_id=$1',[period.id],transaction);
  await sqlRows('DELETE FROM public.periodo_fusion_permitida WHERE periodo_id=$1',[period.id],transaction);

  const remaining=await countPeriodTables(period.id,transaction);
  if(remaining.length)throw new Error('La transacción encontró registros dependientes fuera del orden previsto: '+JSON.stringify(remaining));
  await sqlRows('DELETE FROM public.periodo_academico WHERE id=$1',[period.id],transaction);
  const [periodStillExists]=await sqlRows('SELECT count(*)::int total FROM public.periodo_academico WHERE id=$1',[period.id],transaction);
  if(periodStillExists.total)throw new Error('No se pudo retirar el período 2026-II.');
  const [globalAfter]=[await globals(transaction)];
  if(JSON.stringify(globalBefore)!==JSON.stringify(globalAfter))throw new Error('Los conteos globales cambiaron; la transacción se cancelará.');
  const survivingPeriods=await sqlRows('SELECT id,nombre FROM public.periodo_academico ORDER BY id',[],transaction);
  if(JSON.stringify(otherPeriods)!==JSON.stringify(survivingPeriods))throw new Error('Cambió otro período; la transacción se cancelará.');
  return {ejecutado:true,periodo_eliminado:period.nombre,conteos_antes:countsBefore,conteos_despues:remaining,
    relaciones_sin_periodo:unscoped,datos_globales_conservados:globalAfter,otros_periodos_conservados:survivingPeriods};
 });
};

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const execute=process.argv.includes('--execute');
  if(process.argv.slice(2).some(arg=>arg!=='--execute'&&arg!=='2026-II'))throw new Error('Uso: node scripts/remove-period.js [2026-II] [--execute]');
  const result=await removeAcademicPeriod('2026-II',{execute});
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
 }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
 finally{await db.close();}
}
