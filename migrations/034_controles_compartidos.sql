CREATE TABLE public.intento_acceso (
  clave text PRIMARY KEY,
  intentos integer NOT NULL CHECK (intentos > 0),
  vence timestamptz NOT NULL
);
CREATE INDEX intento_acceso_vence_idx ON public.intento_acceso (vence);
ALTER TABLE public.intento_acceso ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.generacion_horario_bloqueo (
  id integer PRIMARY KEY CHECK (id = 1),
  token uuid NOT NULL,
  vence timestamptz NOT NULL
);
ALTER TABLE public.generacion_horario_bloqueo ENABLE ROW LEVEL SECURITY;
