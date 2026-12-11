-- Solo las materias con programación vigente deben tener docente para finalizar.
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
          AND NOT EXISTS (SELECT 1 FROM public.horario_materia_consolidada f
            WHERE f.periodo_id=m.periodo_id AND f.materia_id=m.id)
      ))
    )
  ) THEN
    RAISE EXCEPTION 'Confirma las importaciones y asigna todos los docentes antes de finalizar.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
