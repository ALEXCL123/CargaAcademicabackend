CREATE OR REPLACE FUNCTION public.proteger_sesion_importada() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  estado_horario text;
  confirmado boolean;
  estado_materia text;
  docente_materia bigint;
  asignacion_materia bigint;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.materia_importada_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.horario_materia m JOIN public.horario_importacion i ON i.id=m.importacion_id
      JOIN public.periodo_academico p ON p.id=i.periodo_id
      WHERE m.id=NEW.materia_importada_id AND (i.confirmado OR p.horario_estado='FINALIZADO')
    ) THEN RAISE EXCEPTION 'No se pueden agregar sesiones a un horario confirmado.' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' AND OLD.materia_importada_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.horario_materia m WHERE m.id=OLD.materia_importada_id
      AND m.importacion_id::text=current_setting('app.delete_word_import_id',true)
  ) THEN RETURN OLD; END IF;
  SELECT p.horario_estado,hi.confirmado,m.estado,m.docente_id,m.asignacion_id
    INTO estado_horario,confirmado,estado_materia,docente_materia,asignacion_materia
  FROM public.sesion_horario s
  JOIN public.horario_materia m ON m.id=s.materia_importada_id
  JOIN public.horario_importacion hi ON hi.id=m.importacion_id
  JOIN public.periodo_academico p ON p.id=hi.periodo_id
  WHERE s.id=OLD.id;
  IF OLD.materia_importada_id IS NULL OR NOT COALESCE(confirmado,false) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'La sesión confirmada desde Word está protegida.' USING ERRCODE='55000';
  END IF;
  IF ROW(NEW.id,NEW.periodo_id,NEW.tipo,NEW.grupo_tutoria_id,NEW.dia,NEW.hora_inicio,NEW.hora_fin,
         NEW.excepcion_duracion,NEW.observaciones,NEW.materia_importada_id,NEW.excepcion)
     IS DISTINCT FROM
     ROW(OLD.id,OLD.periodo_id,OLD.tipo,OLD.grupo_tutoria_id,OLD.dia,OLD.hora_inicio,OLD.hora_fin,
         OLD.excepcion_duracion,OLD.observaciones,OLD.materia_importada_id,OLD.excepcion) THEN
    RAISE EXCEPTION 'No se pueden mover ni modificar los bloques importados.' USING ERRCODE='55000';
  END IF;
  IF (NEW.ambiente_id IS DISTINCT FROM OLD.ambiente_id OR NEW.aula_referencia IS DISTINCT FROM OLD.aula_referencia)
     AND NOT (
       estado_horario<>'FINALIZADO' AND OLD.tipo='CLASE'
       AND current_setting('app.assign_word_room_matter_id',true) IS NOT DISTINCT FROM OLD.materia_importada_id::text
       AND OLD.ambiente_id IS NULL AND NULLIF(btrim(OLD.aula_referencia),'') IS NULL
       AND NEW.docente_id IS NOT DISTINCT FROM OLD.docente_id
       AND NEW.asignacion_id IS NOT DISTINCT FROM OLD.asignacion_id
       AND EXISTS (
         SELECT 1 FROM public.horario_materia m
         JOIN public.horario_grupo_importado gi ON gi.id=m.grupo_importado_id
         LEFT JOIN public.ambiente a ON a.id=NEW.ambiente_id
         WHERE m.id=OLD.materia_importada_id AND m.origen->>'aula_por_verificar'='true'
         AND (
           (NEW.ambiente_id IS NULL AND length(btrim(NEW.aula_referencia)) BETWEEN 1 AND 120)
           OR (a.activo AND NEW.aula_referencia=a.codigo
               AND (a.carrera_exclusiva_id IS NULL OR a.carrera_exclusiva_id=gi.carrera_id))
         )
       )
     ) THEN
    RAISE EXCEPTION 'Solo se puede completar un aula pendiente del horario Word.' USING ERRCODE='55000';
  END IF;
  IF NEW.docente_id IS DISTINCT FROM OLD.docente_id THEN
    IF estado_horario='FINALIZADO' OR estado_materia NOT IN ('PENDIENTE','ASIGNADO')
       OR NEW.docente_id IS DISTINCT FROM docente_materia THEN
      RAISE EXCEPTION 'Solo se puede asignar un docente a un bloque pendiente.' USING ERRCODE='55000';
    END IF;
  END IF;
  IF NEW.asignacion_id IS DISTINCT FROM OLD.asignacion_id
     AND (estado_horario<>'FINALIZADO' OR NEW.asignacion_id IS DISTINCT FROM asignacion_materia) THEN
    RAISE EXCEPTION 'La sesión solo se vincula a la carga generada del horario.' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
