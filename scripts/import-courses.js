import {writeFile} from 'node:fs/promises';
import db from '../src/config/db.js';
import {env} from '../src/config/env.js';
import {importCourses,readCourseFile} from '../src/services/course-import.service.js';
const args=process.argv.slice(2),file=args[0];
const option=name=>args.find(a=>a.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
try{
 if(!file)throw new Error('Uso: npm run import:courses -- archivo.csv --periodo=ID [--dry-run] [--reporte=ruta.json]');
 if(process.env.NODE_ENV==='production')throw new Error('La importación por terminal se utiliza en desarrollo.');
 await db.authenticate();
 const result=await importCourses(await readCourseFile(file),{periodId:option('periodo'),dryRun:args.includes('--dry-run')});
 const report={base:env.db.name,esquema:'public',archivo:file,...result};
 if(option('reporte'))await writeFile(option('reporte'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({...report,insertados:result.insertados.length,existentes:result.existentes.length},null,2));
}catch(error){console.error(error.message);process.exitCode=1;}finally{await db.close();}
