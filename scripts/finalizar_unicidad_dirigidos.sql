\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE public.curso_dirigido IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.dirigidos_por_resolver) THEN RAISE EXCEPTION 'Resuelve los dirigidos ambiguos antes de aplicar la unicidad.'; END IF; END $$;
ALTER TABLE public.curso_dirigido ADD CONSTRAINT curso_dirigido_unico_semestre_escuela UNIQUE (periodo_id,carrera_id,asignatura_id);
COMMIT;
