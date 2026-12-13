ALTER TABLE public.sesion_horario ADD COLUMN practica_preprofesional boolean NOT NULL DEFAULT false;
ALTER TABLE public.ocupacion_docente ADD COLUMN practica_preprofesional boolean NOT NULL DEFAULT false;
ALTER TABLE public.ocupacion_grupo ADD COLUMN practica_preprofesional boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.sesion_es_ppp(materia bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM public.horario_materia m WHERE m.id=materia AND m.tipo='CLASE'
  AND regexp_replace(translate(lower(COALESCE(m.origen->>'nombre','')),
    'áéíóúü','aeiouu'),'[^[:alnum:]]+',' ','g') ~ '\m(p *p *p|practicas? +pre *profesional(es)?)\M')
$$;

ALTER TABLE public.sesion_horario DISABLE TRIGGER sesion_importada_protegida;
UPDATE public.sesion_horario SET practica_preprofesional=true WHERE public.sesion_es_ppp(materia_importada_id);
ALTER TABLE public.sesion_horario ENABLE TRIGGER sesion_importada_protegida;
UPDATE public.ocupacion_docente o SET practica_preprofesional=true
 FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.practica_preprofesional;
UPDATE public.ocupacion_grupo o SET practica_preprofesional=true
 FROM public.sesion_horario s WHERE s.id=o.sesion_id AND s.practica_preprofesional;

CREATE FUNCTION public.marcar_sesion_ppp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.practica_preprofesional := public.sesion_es_ppp(NEW.materia_importada_id);
 RETURN NEW;
END $$;
CREATE TRIGGER marcar_sesion_ppp BEFORE INSERT OR UPDATE OF materia_importada_id,practica_preprofesional
 ON public.sesion_horario FOR EACH ROW EXECUTE FUNCTION public.marcar_sesion_ppp();

CREATE FUNCTION public.marcar_ocupacion_ppp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.practica_preprofesional := COALESCE((SELECT s.practica_preprofesional
  FROM public.sesion_horario s WHERE s.id=NEW.sesion_id),false);
 RETURN NEW;
END $$;
CREATE TRIGGER marcar_ocupacion_docente_ppp BEFORE INSERT OR UPDATE ON public.ocupacion_docente
 FOR EACH ROW EXECUTE FUNCTION public.marcar_ocupacion_ppp();
CREATE TRIGGER marcar_ocupacion_grupo_ppp BEFORE INSERT OR UPDATE ON public.ocupacion_grupo
 FOR EACH ROW EXECUTE FUNCTION public.marcar_ocupacion_ppp();

ALTER TABLE public.sesion_horario DROP CONSTRAINT sin_cruce_ambiente, DROP CONSTRAINT sin_cruce_docente,
 ADD CONSTRAINT sin_cruce_ambiente EXCLUDE USING gist (periodo_id WITH =, dia WITH =, ambiente_id WITH =, rango_minutos WITH &&)
  WHERE (NOT fusion_consolidada AND NOT practica_preprofesional) DEFERRABLE INITIALLY IMMEDIATE,
 ADD CONSTRAINT sin_cruce_docente EXCLUDE USING gist (periodo_id WITH =, dia WITH =, docente_id WITH =, rango_minutos WITH &&)
  WHERE (docente_id IS NOT NULL AND NOT fusion_consolidada AND NOT practica_preprofesional) DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE public.ocupacion_grupo DROP CONSTRAINT sin_cruce_grupo,
 ADD CONSTRAINT sin_cruce_grupo EXCLUDE USING gist (periodo_id WITH =, grupo_id WITH =, dia WITH =, rango_minutos WITH &&)
  WHERE (NOT fusion_consolidada AND NOT practica_preprofesional) DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE public.ocupacion_docente DROP CONSTRAINT sin_cruce_ocupacion_docente,
 ADD CONSTRAINT sin_cruce_ocupacion_docente EXCLUDE USING gist (periodo_id WITH =, docente_id WITH =, dia WITH =, rango_minutos WITH &&)
  WHERE (NOT fusion_consolidada AND NOT practica_preprofesional) DEFERRABLE INITIALLY IMMEDIATE;
