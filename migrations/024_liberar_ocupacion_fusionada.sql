-- Un bloque consolidado conserva sus datos de origen y libera su aula,
-- docente y grupo también para las restricciones de PostgreSQL.
ALTER TABLE public.sesion_horario
  ADD COLUMN fusion_consolidada boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT fusion_consolidada OR materia_importada_id IS NOT NULL),
  DROP CONSTRAINT sin_cruce_ambiente,
  DROP CONSTRAINT sin_cruce_docente,
  ADD CONSTRAINT sin_cruce_ambiente
    EXCLUDE USING gist (periodo_id WITH =, dia WITH =, ambiente_id WITH =, rango_minutos WITH &&)
    WHERE (NOT fusion_consolidada) DEFERRABLE INITIALLY IMMEDIATE,
  ADD CONSTRAINT sin_cruce_docente
    EXCLUDE USING gist (periodo_id WITH =, dia WITH =, docente_id WITH =, rango_minutos WITH &&)
    WHERE (docente_id IS NOT NULL AND NOT fusion_consolidada) DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE public.ocupacion_grupo
  ADD COLUMN fusion_consolidada boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT sin_cruce_grupo,
  ADD CONSTRAINT sin_cruce_grupo
    EXCLUDE USING gist (periodo_id WITH =, grupo_id WITH =, dia WITH =, rango_minutos WITH &&)
    WHERE (NOT fusion_consolidada) DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE public.ocupacion_docente
  ADD COLUMN fusion_consolidada boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT ocupacion_docente_periodo_id_docente_id_dia_rango_minutos_excl,
  ADD CONSTRAINT sin_cruce_ocupacion_docente
    EXCLUDE USING gist (periodo_id WITH =, docente_id WITH =, dia WITH =, rango_minutos WITH &&)
    WHERE (NOT fusion_consolidada) DEFERRABLE INITIALLY IMMEDIATE;

CREATE FUNCTION public.actualizar_ocupacion_fusion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ids bigint[];
  consolidar boolean := TG_OP = 'INSERT';
BEGIN
  IF consolidar THEN
    ids := NEW.materias_consolidadas;
  ELSE
    ids := OLD.materias_consolidadas;
    -- Al retirar una importación se valida la programación que quede
    -- después de completar toda la operación.
    SET CONSTRAINTS public.sin_cruce_ambiente, public.sin_cruce_docente,
      public.sin_cruce_grupo, public.sin_cruce_ocupacion_docente DEFERRED;
  END IF;

  UPDATE public.sesion_horario s SET fusion_consolidada=consolidar
    WHERE s.materia_importada_id=ANY(ids);
  UPDATE public.ocupacion_grupo o SET fusion_consolidada=consolidar
    FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.materia_importada_id=ANY(ids);
  UPDATE public.ocupacion_docente o SET fusion_consolidada=consolidar
    FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.materia_importada_id=ANY(ids);
  RETURN NULL;
END
$$;

CREATE TRIGGER horario_fusion_actualizar_ocupacion
AFTER INSERT OR DELETE ON public.horario_fusion
FOR EACH ROW EXECUTE FUNCTION public.actualizar_ocupacion_fusion();

UPDATE public.sesion_horario s SET fusion_consolidada=true
  FROM public.horario_materia_consolidada m WHERE m.materia_id=s.materia_importada_id;
UPDATE public.ocupacion_grupo o SET fusion_consolidada=true
  FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.fusion_consolidada;
UPDATE public.ocupacion_docente o SET fusion_consolidada=true
  FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.fusion_consolidada;
