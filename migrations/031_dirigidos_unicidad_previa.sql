-- Los duplicados anteriores permanecen visibles para decisión académica.
CREATE VIEW public.dirigidos_por_resolver AS
 SELECT periodo_id,carrera_id,asignatura_id,array_agg(id ORDER BY id) registros,
  array_agg(docente_periodo_id ORDER BY id) docentes
 FROM public.curso_dirigido GROUP BY periodo_id,carrera_id,asignatura_id HAVING count(*)>1;

CREATE FUNCTION public.impedir_dirigido_duplicado_nuevo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (NEW.periodo_id,NEW.carrera_id,NEW.asignatura_id)=
    (OLD.periodo_id,OLD.carrera_id,OLD.asignatura_id) THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','dirigido',NEW.periodo_id,NEW.carrera_id,NEW.asignatura_id),0));
  IF EXISTS (SELECT 1 FROM public.curso_dirigido WHERE periodo_id=NEW.periodo_id AND carrera_id=NEW.carrera_id
      AND asignatura_id=NEW.asignatura_id AND id IS DISTINCT FROM NEW.id) THEN
    RAISE EXCEPTION 'Ya existe un dirigido de la asignatura en esta escuela y semestre.' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER impedir_dirigido_duplicado_nuevo BEFORE INSERT OR UPDATE OF periodo_id,carrera_id,asignatura_id
  ON public.curso_dirigido FOR EACH ROW EXECUTE FUNCTION public.impedir_dirigido_duplicado_nuevo();
