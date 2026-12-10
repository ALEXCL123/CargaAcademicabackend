-- Habilita solo la transición autorizada de un nombrado fijo a una asignación manual.
CREATE OR REPLACE FUNCTION public.proteger_materia_importada() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  estado_horario text;
  confirmado boolean;
  docente_asignacion bigint;
  periodo_asignacion bigint;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT p.horario_estado,hi.confirmado INTO estado_horario,confirmado
    FROM public.periodo_academico p JOIN public.horario_importacion hi ON hi.periodo_id=p.id
    WHERE hi.id=NEW.importacion_id;
    IF COALESCE(confirmado,false) OR estado_horario='FINALIZADO' THEN
      RAISE EXCEPTION 'No se pueden agregar clases a un horario confirmado.' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' AND current_setting('app.delete_word_import_id',true)=OLD.importacion_id::text THEN
    RETURN OLD;
  END IF;
  SELECT p.horario_estado,hi.confirmado INTO estado_horario,confirmado
  FROM public.periodo_academico p JOIN public.horario_importacion hi ON hi.periodo_id=p.id
  WHERE hi.id=OLD.importacion_id;
  IF NOT COALESCE(confirmado,false) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'El horario importado confirmado está protegido.' USING ERRCODE='55000';
  END IF;
  IF OLD.estado='FIJO' AND NOT (
    estado_horario<>'FINALIZADO' AND OLD.tipo='CLASE' AND NEW.estado='ASIGNADO'
    AND NEW.docente_id IS DISTINCT FROM OLD.docente_id
    AND current_setting('app.replace_word_teacher_matter_id',true) IS NOT DISTINCT FROM OLD.id::text
    AND EXISTS (
      SELECT 1 FROM public.docente_periodo dp
      WHERE dp.periodo_id=OLD.periodo_id AND dp.docente_id=OLD.docente_id AND dp.tipo='NOMBRADO'
    )
  ) THEN
    IF to_jsonb(NEW)-'asignacion_id' IS DISTINCT FROM to_jsonb(OLD)-'asignacion_id' THEN
      RAISE EXCEPTION 'El curso asignado en el Word es fijo y está protegido.' USING ERRCODE='55000';
    END IF;
  ELSIF estado_horario='FINALIZADO' THEN
    IF to_jsonb(NEW)-'asignacion_id' IS DISTINCT FROM to_jsonb(OLD)-'asignacion_id' THEN
      RAISE EXCEPTION 'El horario finalizado está protegido.' USING ERRCODE='55000';
    END IF;
  ELSE
    IF to_jsonb(NEW)-'estado'-'docente_id'-'asignacion_id'-'disponibilidad_verificada_en' IS DISTINCT FROM
       to_jsonb(OLD)-'estado'-'docente_id'-'asignacion_id'-'disponibilidad_verificada_en' THEN
      RAISE EXCEPTION 'Solo se puede asignar o retirar el docente del bloque importado.' USING ERRCODE='55000';
    END IF;
    IF (NEW.estado='ASIGNADO') IS DISTINCT FROM (NEW.docente_id IS NOT NULL)
       OR NEW.estado NOT IN ('PENDIENTE','ASIGNADO') THEN
      RAISE EXCEPTION 'Estado del bloque docente inválido.' USING ERRCODE='23514';
    END IF;
    IF NEW.estado='ASIGNADO' AND NEW.disponibilidad_verificada_en IS NULL THEN
      RAISE EXCEPTION 'Verifica la disponibilidad del docente antes de asignarlo.' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.asignacion_id IS DISTINCT FROM OLD.asignacion_id THEN
    IF estado_horario<>'FINALIZADO' OR OLD.asignacion_id IS NOT NULL OR NEW.asignacion_id IS NULL THEN
      RAISE EXCEPTION 'La asignación solo se vincula al finalizar el horario.' USING ERRCODE='55000';
    END IF;
    SELECT docente_id,periodo_id INTO docente_asignacion,periodo_asignacion
    FROM public.asignacion_carga WHERE id=NEW.asignacion_id;
    IF docente_asignacion IS DISTINCT FROM OLD.docente_id OR periodo_asignacion IS DISTINCT FROM OLD.periodo_id THEN
      RAISE EXCEPTION 'La carga generada no coincide con el horario importado.' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
