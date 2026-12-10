import db from '../src/config/db.js';
import {rows} from '../src/services/database.js';
import {repairSharedWordCourses} from '../src/services/imported-schedule.service.js';

const apply=process.argv.includes('--apply');
try{
 for(const {id} of await rows('SELECT id FROM public.horario_importacion ORDER BY id')){
  console.log(JSON.stringify(await repairSharedWordCourses(id,{apply})));
 }
}finally{
 await db.close();
}
