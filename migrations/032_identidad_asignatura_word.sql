DROP INDEX public.horario_asignatura_importada_codigo_uq;
CREATE UNIQUE INDEX horario_asignatura_importada_codigo_uq
  ON public.horario_asignatura_importada
  (periodo_id, carrera_id, COALESCE(ciclo, 0), lower(btrim(COALESCE(malla_referencia,''))),
   upper(btrim(codigo)), lower(btrim(nombre)))
  WHERE codigo IS NOT NULL AND btrim(codigo) <> '';
