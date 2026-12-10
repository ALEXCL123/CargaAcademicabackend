-- Permite borrar una importación concreta dentro de su transacción autorizada.
-- Las protecciones siguen activas para todas las demás filas y operaciones.
CREATE OR REPLACE FUNCTION public.proteger_estado_horario_importado() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE importacion text;
BEGIN
  importacion := current_setting('app.delete_word_import_id', true);
  IF OLD.horario_estado='FINALIZADO' AND NEW.horario_estado IS DISTINCT FROM OLD.horario_estado THEN
    IF NEW.horario_estado<>'REVISION' OR importacion IS NULL OR importacion='' OR NOT EXISTS (
      SELECT 1 FROM public.horario_importacion i WHERE i.id=importacion::bigint AND i.periodo_id=OLD.id
    ) THEN
      RAISE EXCEPTION 'El horario finalizado no se puede reabrir.' USING ERRCODE='55000';
    END IF;
  END IF;
  IF NEW.horario_estado='FINALIZADO' AND (
    NOT EXISTS (SELECT 1 FROM public.horario_importacion i WHERE i.periodo_id=NEW.id)
    OR EXISTS (
      SELECT 1 FROM public.horario_importacion i
      WHERE i.periodo_id=NEW.id AND (NOT i.confirmado OR EXISTS (
        SELECT 1 FROM public.horario_materia m WHERE m.importacion_id=i.id AND m.estado='PENDIENTE'
      ))
    )
  ) THEN
    RAISE EXCEPTION 'Confirma las importaciones y asigna todos los docentes antes de finalizar.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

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
  IF OLD.estado='FIJO' THEN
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
  IF ROW(NEW.id,NEW.periodo_id,NEW.tipo,NEW.grupo_tutoria_id,NEW.ambiente_id,NEW.dia,NEW.hora_inicio,NEW.hora_fin,
         NEW.excepcion_duracion,NEW.observaciones,NEW.materia_importada_id,NEW.excepcion)
     IS DISTINCT FROM
     ROW(OLD.id,OLD.periodo_id,OLD.tipo,OLD.grupo_tutoria_id,OLD.ambiente_id,OLD.dia,OLD.hora_inicio,OLD.hora_fin,
         OLD.excepcion_duracion,OLD.observaciones,OLD.materia_importada_id,OLD.excepcion) THEN
    RAISE EXCEPTION 'No se pueden mover ni modificar los bloques importados.' USING ERRCODE='55000';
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

CREATE OR REPLACE FUNCTION public.proteger_importacion_horario() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE estado_horario text;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT horario_estado INTO estado_horario FROM public.periodo_academico WHERE id=NEW.periodo_id;
    IF estado_horario='FINALIZADO' THEN
      RAISE EXCEPTION 'No se puede importar un Word en un horario finalizado.' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' AND current_setting('app.delete_word_import_id',true)=OLD.id::text THEN RETURN OLD; END IF;
  IF OLD.confirmado AND (TG_OP='DELETE' OR to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
    RAISE EXCEPTION 'La importación confirmada está protegida.' USING ERRCODE='55000';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.proteger_oferta_horario_importado() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE materia_id bigint;
BEGIN
  IF TG_OP='DELETE' AND EXISTS (
    SELECT 1 FROM public.horario_materia m WHERE m.id=OLD.materia_id
      AND m.importacion_id::text=current_setting('app.delete_word_import_id',true)
  ) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN
    materia_id:=OLD.materia_id;
    IF EXISTS (SELECT 1 FROM public.horario_materia m JOIN public.horario_importacion i ON i.id=m.importacion_id
      WHERE m.id=materia_id AND i.confirmado) THEN
      RAISE EXCEPTION 'Las asignaturas vinculadas al horario importado están protegidas.' USING ERRCODE='55000';
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    materia_id:=NEW.materia_id;
    IF EXISTS (SELECT 1 FROM public.horario_materia m JOIN public.horario_importacion i ON i.id=m.importacion_id
      WHERE m.id=materia_id AND i.confirmado) THEN
      RAISE EXCEPTION 'Las asignaturas vinculadas al horario importado están protegidas.' USING ERRCODE='55000';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
