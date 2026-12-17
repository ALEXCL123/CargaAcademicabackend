import { deletePeriod, inspectPeriodDeletion } from '../services/period-deletion.service.js';
import * as directed from '../services/directed-courses.service.js';
import * as catalog from '../services/catalog.service.js';
import { deleteCourse, inspectCourseDeletion } from '../services/course-deletion.service.js';
import * as load from '../services/load.service.js';
import * as schedule from '../services/schedule.service.js';
import * as documents from '../services/documents.service.js';
import * as fusion from '../services/fusion.service.js';
import { removePermittedCombination, savePermittedCombination } from '../services/permitted-fusion.service.js';
import { getScheduleFusions, saveScheduleFusion } from '../services/schedule-fusion.service.js';
import * as reports from '../services/reports.service.js';
import * as externalStaff from '../services/external-staff.service.js';
import { deleteTeacher, inspectTeacherDeletion } from '../services/teacher-deletion.service.js';
import { checkTeacherIdentity } from '../services/teacher-identity.service.js';
import * as imported from '../services/imported-schedule.service.js';
import { storeTemporaryDownload } from '../services/storage-word.service.js';

const send = async (res, content, mime, filename) => {
  if (process.env.VERCEL === '1' && content.length > 3 * 1024 * 1024) {
    const url = await storeTemporaryDownload(content, mime, filename);
    return res.set('Cache-Control', 'no-store').json({ url });
  }
  return res.type(mime).attachment(filename).send(content);
};
export const config = async (req,res) => res.json(await catalog.getConfig());
export const editConfig = async (req,res) => res.json(await catalog.saveConfig(req.body));
export const periods = async (req,res) => res.json(await catalog.listPeriods());
export const savePeriod = async (req,res) => res.status(req.params.id ? 200 : 201).json(await catalog.savePeriod(req.body,req.params.id));
export const activatePeriod = async (req,res) => res.json(await catalog.activatePeriod(req.params.id));
export const periodDeletionImpact = async (req,res) => res.json(await inspectPeriodDeletion(req.params.id));
export const removePeriod = async (req,res) => { await deletePeriod(req.params.id,req.body); res.sendStatus(204); };
export const closePeriod = async (req,res) => res.json(await schedule.closePeriod(req.params.id));
export const list = async (req,res) => res.json(await catalog.list(req.params.resource,req.query));
export const detail = async (req,res) => res.json(await catalog.detail(req.params.resource,req.params.id));
export const save = async (req,res) => res.status(req.params.id ? 200 : 201).json(await catalog.save(req.params.resource,req.body,req.params.id));
export const remove = async (req,res) => { await catalog.remove(req.params.resource,req.params.id); res.sendStatus(204); };
export const uploadPdf = async (req,res) => res.json(await documents.uploadPdf(req.params.id,req.get('X-Filename'),req.body));
export const readPdf = async (req,res) => send(res,await documents.readPdf(req.params.id),'application/pdf','documento.pdf');
export const staff = async (req,res) => res.status(req.params.id ? 200 : 201).json(await catalog.saveStaff(req.params.period,req.body,req.params.id));
export const removeSemesterCourse = async (req,res) => { await catalog.removeSemesterCourse(req.params.period,req.params.id); res.sendStatus(204); };
export const saveCourse = async (req,res) => res.status(req.params.id ? 200 : 201).json(await catalog.saveCourse(req.body,req.params.id));
export const courseDeletionImpact = async (req,res) => res.json(await inspectCourseDeletion(req.params.id));
export const removeCourse = async (req,res) => { await deleteCourse(req.params.id,req.body?.revision); res.sendStatus(204); };
export const suspendExternalStaff = async(req,res)=>res.json(await externalStaff.suspendExternalStaff(req.params.id,req.body));
export const externalStaffDeletionImpact = async(req,res)=>res.json(await externalStaff.inspectExternalStaffDeletion(req.params.id));
export const removeExternalStaff = async(req,res)=>{await externalStaff.deleteExternalStaff(req.params.id,req.body?.revision);res.sendStatus(204);};
export const checkTeacher = async(req,res)=>res.json(await checkTeacherIdentity(req.body));
export const staffDeletionImpact = async(req,res)=>res.json(await inspectTeacherDeletion(req.params.id));
export const removeStaff = async(req,res)=>{await deleteTeacher(req.params.id,req.body?.revision);res.sendStatus(204);};
export const importWord = async(req,res)=>res.json(await imported.previewWord(req.params.period,req.body,decodeURIComponent(req.get('X-Filename')||'horario.docx'),req.query.carrera_id));
export const imports = async(req,res)=>res.set('Cache-Control','no-store').json(await imported.listImports(req.params.period));
export const readImport = async(req,res)=>res.set('Cache-Control','no-store').json(await imported.readImport(req.params.period,req.params.id));
export const removeImport = async(req,res)=>{await imported.deleteImport(req.params.period,req.params.id,req.body);res.sendStatus(204);};
export const correctImport = async(req,res)=>res.json(await imported.saveResolutions(req.params.period,req.params.id,req.body));
export const confirmImport = async(req,res)=>res.json(await imported.confirmImport(req.params.period,req.params.id));
export const importedCandidates = async(req,res)=>res.json(await imported.teacherCandidates(req.params.period,req.params.id));
export const importedAssignmentConflicts = async(req,res)=>res.json(await imported.getAssignmentConflicts(req.params.period,req.params.id));
export const validateImported = async(req,res)=>res.json(await imported.validateImportedTeacher(req.params.period,req.params.id,req.body));
export const assignImported = async(req,res)=>res.json(await imported.assignImportedTeacher(req.params.period,req.params.id,req.body));
export const assignImportedRoom = async(req,res)=>res.json(await imported.assignImportedRoom(req.params.period,req.params.id,req.body));
export const authorizeImportedRoom = async(req,res)=>res.json(await imported.saveRoomConflictAuthorization(req.params.period,req.params.id,req.body));
export const reviewImported = async(req,res)=>res.json(await imported.reviewImportedSchedule(req.params.period));
export const finalizeImported = async(req,res)=>res.json(await imported.finalizeImportedSchedule(req.params.period));
export const generateImported = async(req,res)=>res.json(await imported.generateImportedLoad(req.params.period));
export const specialtyData = async(_req,res)=>res.json(await imported.specialtyData());
export const saveSpecialty = async(req,res)=>res.status(201).json(await imported.saveSpecialty(req.body));
export const linkSpecialties = async(req,res)=>res.json(await imported.linkSpecialties(req.params.entity,req.params.id,req.body));
export const changeCourseOffers = async (req,res) => res.json(await catalog.changeCourseOffers(req.params.period,req.body));
export const offerCourses = async (req,res) => res.json(await catalog.offerCourses(req.params.period,req.body));
export const fusions = async (req,res) => res.json(await fusion.listFusions(req.params.period));
export const removeFusion = async (req,res) => { await fusion.removeFusion(req.params.period,req.params.id); res.sendStatus(204); };
export const scheduleFusions = async (req,res) => res.json(await getScheduleFusions(req.params.period,req.query.carrera_id));
export const createPermittedFusion = async (req,res) =>
  res.status(201).json(await savePermittedCombination(req.params.period,req.params.career,req.body));
export const updatePermittedFusion = async (req,res) =>
  res.json(await savePermittedCombination(req.params.period,req.params.career,req.body,req.params.key));
export const deletePermittedFusion = async (req,res) => {
  await removePermittedCombination(req.params.period,req.params.career,req.params.key);
  res.sendStatus(204);
};
export const authorizeFusion = async (req,res) => {
  const result = await saveScheduleFusion(req.params.period,req.body);
  res.status(result.fusion ? 201 : 200).json(result);
};
export const readLoad = async (req,res) => res.set('Cache-Control','no-store').json(await load.getLoad(req.params.period,undefined,{includeProvisional:true}));
export const saveAssignment = async (req,res) => res.status(req.params.id ? 200 : 201).json(await load.saveAssignment(req.params.period,req.body,req.params.id));
export const removeAssignment = async (req,res) => { await load.removeAssignment(req.params.period,req.params.id,req.body); res.sendStatus(204); };
export const completeLoad = async (req,res) => res.json(await load.completeLoad(req.params.period));
export const readSchedule = async (req,res) => res.json(await schedule.getSchedule(req.params.period));
export const saveExternalClass = async (req,res) => res.status(req.params.id ? 200 : 201)
  .json(await load.saveAssignment(req.params.period,{...req.body,modalidad:'REGULAR'},req.params.id,{external:true}));
export const removeExternalClass = async (req,res) => {
  await load.removeAssignment(req.params.period,req.params.id,req.body,{external:true});
  res.sendStatus(204);
};
export const saveSession = async (req,res) => res.status(req.params.id ? 200 : 201).json(await schedule.saveSession(req.params.period,req.body,req.params.id));
export const removeSession = async (req,res) => { await schedule.removeSession(req.params.period,req.params.id); res.sendStatus(204); };
export const propose = async (req,res) => res.json(await schedule.proposeSchedule(req.params.period,req.body));
export const apply = async (req,res) => res.json(await schedule.applySchedule(req.params.period,req.body));
export const previewLoad = async (req,res) => res.json(await reports.loadReport(req.params.period));
export const exportLoad = async (req,res) => send(res,await reports.exportLoad(req.params.period),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','carga-academica.xlsx');
export const previewSchedule = async (req,res) => res.json(await reports.scheduleReport(req.params.period,req.params.career));
export const exportFinalSchedule = async (req,res) => {
 const file=await reports.exportFinalSchedule(req.params.period,req.params.career,req.params.format);
 res.set('Cache-Control','no-store');
 return send(res,file.bytes,file.mime,file.name);
};
export const exportSchedule = async (req,res) => send(res,await reports.exportSchedule(req.params.period,req.params.career,req.body?.documentos,req.body?.posicion),'application/pdf','horarios.pdf');


export const directedCourses = async(req,res)=>res.json(await directed.readDirectedCourses(req.params.period,req.params.career));
export const saveDirectedCourse = async(req,res)=>res.status(req.params.id?200:201)
  .json(await directed.saveDirectedCourse(req.params.period,req.params.career,req.body,req.params.id));
export const removeDirectedCourse = async(req,res)=>{
  await directed.removeDirectedCourse(req.params.period,req.params.career,req.params.id);
  res.status(204).end();
};
