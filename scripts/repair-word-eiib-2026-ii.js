import assert from 'node:assert/strict';
import db from '../src/config/db.js';
import { atomic, one, rows } from '../src/services/database.js';
import { parseWordSchedule } from '../src/services/word-schedule.parser.js';

const fingerprint = 'abc707645e0329bf563e32d7b551f43994ffbfa1c3e749bff68719ee5d02951b';
const key = '6|AEI62|';
const apply = process.argv.includes('--apply');

try {
  const result = await atomic(async tx => {
    const record = await one(`SELECT i.* FROM public.horario_importacion i
      JOIN public.periodo_academico p ON p.id=i.periodo_id
      JOIN public.carrera c ON c.id=(i.original->>'carrera_id')::bigint
      WHERE i.sha256=$1 AND i.confirmado AND p.anio=2026 AND p.numero=2 AND p.estado='BORRADOR'
        AND p.horario_estado<>'FINALIZADO' AND p.carga_generada_en IS NULL AND c.codigo='EIIB'
      FOR UPDATE OF i,p`, [fingerprint], tx);
    assert.ok(record, 'No se encontró la importación confirmada y abierta de EIIB 2026-II.');
    const source = await parseWordSchedule(record.documento);
    assert.equal(source.sha256, fingerprint);
    const sourceUnit = source.unidades.find(unit => unit.clave === key);
    const expected = sourceUnit?.bloques.find(block => block.dia === 3 && block.aula_original === '302');
    assert.deepEqual([expected?.inicio, expected?.fin], [17,18]);

    const target = await one(`SELECT m.id materia_id,m.origen,m.horas_academicas,m.docente_id,s.id sesion_id,s.hora_inicio,
      s.docente_id docente_sesion, s.ambiente_id,m.grupo_importado_id
      FROM public.horario_materia m JOIN public.sesion_horario s ON s.materia_importada_id=m.id
      JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
      WHERE m.importacion_id=$1 AND m.clave=$2 AND m.asignacion_id IS NULL AND s.asignacion_id IS NULL
        AND g.ciclo=6 AND g.etiqueta='Único' AND s.dia=3 AND s.hora_fin='18:00' AND s.aula_referencia='302'
      FOR UPDATE OF m,s`, [record.id,key], tx);
    assert.ok(target, 'No se encontró el bloque exacto de AEI62 sin carga generada.');
    const occupancy = await one(`SELECT EXISTS(SELECT 1 FROM public.ocupacion_docente WHERE sesion_id=$1)
      OR EXISTS(SELECT 1 FROM public.ocupacion_grupo WHERE sesion_id=$1) AS existe`, [target.sesion_id], tx);
    assert.equal(occupancy.existe,false,'El bloque tiene ocupaciones vinculadas que requieren una reparación aparte.');
    const index = target.origen.bloques.findIndex(block =>
      block.dia===3 && block.aula_original==='302' && block.tabla===expected.tabla && block.fila===expected.fila);
    const storedUnit = record.original.unidades.find(unit=>unit.clave===key);
    const stored = storedUnit?.bloques[index];
    assert.equal(stored?.dia,3);
    if(target.hora_inicio==='17:00:00'){
      assert.equal(Number(target.horas_academicas),5);
      assert.equal(stored.inicio,17);
      assert.equal(target.origen.bloques[index].inicio,17);
      return {estado:'Ya corregido',sesion:target.sesion_id};
    }
    assert.equal(target.hora_inicio,'16:00:00');
    assert.equal(Number(target.horas_academicas),6);
    assert.equal(target.origen.bloques[index]?.inicio,16);
    assert.equal(stored.inicio,16);
    assert.equal(target.docente_sesion,target.docente_id);

    const plan = {
      importacion:record.id, materia:target.materia_id, sesion:target.sesion_id, docente:target.docente_id,
      dia:'miércoles', aula:'302', anterior:'16:00–18:00', corregido:'17:00–18:00',
      horasAcademicas:{anterior:6,corregido:5},
    };
    if(!apply) return {estado:'Previsualización de la reparación',...plan};

    stored.inicio=17;
    target.origen.bloques[index].inicio=17;
    for(const selection of [target.origen.seleccion,record.resoluciones[key]]){
      const block=selection?.bloques?.[index];
      if(block){
        assert.equal(block.inicio,16);
        block.inicio=17;
      }
    }

    // The table locks from ALTER TABLE keep the protected window inside this transaction.
    await rows('ALTER TABLE public.sesion_horario DISABLE TRIGGER sesion_importada_protegida',[],tx);
    await rows('ALTER TABLE public.horario_materia DISABLE TRIGGER horario_materia_protegida',[],tx);
    await rows('ALTER TABLE public.horario_importacion DISABLE TRIGGER importacion_horario_protegida',[],tx);
    const session=await one(`UPDATE public.sesion_horario SET hora_inicio='17:00' WHERE id=$1
      RETURNING hora_inicio,docente_id,ambiente_id`,[target.sesion_id],tx);
    assert.deepEqual(session,{hora_inicio:'17:00:00',docente_id:target.docente_sesion,ambiente_id:target.ambiente_id});
    const matter=await one(`UPDATE public.horario_materia SET horas_academicas=5,origen=$2 WHERE id=$1
      RETURNING docente_id,grupo_importado_id`,[target.materia_id,JSON.stringify(target.origen)],tx);
    assert.deepEqual(matter,{docente_id:target.docente_id,grupo_importado_id:target.grupo_importado_id});
    await rows('UPDATE public.horario_importacion SET original=$2,resoluciones=$3 WHERE id=$1',
      [record.id,JSON.stringify(record.original),JSON.stringify(record.resoluciones)],tx);
    await rows('SET CONSTRAINTS ALL IMMEDIATE',[],tx);
    await rows('ALTER TABLE public.horario_importacion ENABLE TRIGGER importacion_horario_protegida',[],tx);
    await rows('ALTER TABLE public.horario_materia ENABLE TRIGGER horario_materia_protegida',[],tx);
    await rows('ALTER TABLE public.sesion_horario ENABLE TRIGGER sesion_importada_protegida',[],tx);
    return {estado:'Corregido',...plan};
  });
  console.log(JSON.stringify(result,null,2));
} finally {
  await db.close();
}
