export function contractedLoad(teacher, assigned, incoming = 0) {
  if (teacher?.tipo !== 'CONTRATADO') return null;

  // A contractual condition can specify the total while jornada stores its lective half.
  const contractualHours = teacher.condicion?.trim().match(/^C\s*([1-9]\d*)\s*(?:H(?:RS?|ORAS?)?\.?)?$/i)?.[1];
  const maximo = Number(contractualHours ?? teacher.jornada);
  if (!Number.isSafeInteger(maximo) || maximo <= 0) return null;
  const minimo = maximo / 2;
  const projected = assigned + incoming;
  return {
    minimo,
    maximo,
    horas_disponibles: Math.max(0, maximo - assigned),
    estado_carga: assigned > maximo ? 'SOBRECARGA'
      : assigned === 0 ? 'SIN_CARGA'
        : assigned < minimo ? 'INSUFICIENTE'
          : assigned === maximo ? 'COMPLETA' : 'VALIDA',
    admite_asignacion: projected <= maximo,
  };
}

export function contractedLoadIssue(teacher, hours, contract = contractedLoad(teacher, hours)) {
  if (!contract) return null;
  const { minimo, maximo } = contract;
  if (hours > maximo) {
    return `${teacher.nombre_completo}: tiene ${hours} h y supera el máximo contratado de ${maximo} h.`;
  }
  if (hours < minimo && teacher.activo && !teacher.suspendido && teacher.situacion === 'DOCENCIA') {
    return `${teacher.nombre_completo}: tiene ${hours} h. Faltan ${minimo - hours} h para el mínimo contratado de ${minimo} h.`;
  }
  return null;
}
