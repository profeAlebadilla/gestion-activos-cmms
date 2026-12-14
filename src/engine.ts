import Papa from "papaparse";

export const FILES = [
  "00_Descarga_CMMS.csv",
  "01_Maestro_activos.csv",
  "02_Parte_operacion.csv",
  "03_Fallas_confirmadas.csv",
  "04_Cartera_OT.csv",
  "05_Capacidad_semanal.csv",
  "06_Tratamientos.csv",
  "07_Lote_prueba.csv",
] as const;

export type FileName = (typeof FILES)[number];
export type CsvRecord = Record<string, string>;
export type DataRow = { file: FileName; line: number; raw: CsvRecord; values: CsvRecord };
export type Sources = Partial<Record<FileName, DataRow[]>>;
export type Filters = { area: string; family: string; equipment: string };
export type ParetoRow = {
  mode: string;
  alerts: number;
  downtime: number | null;
  cost: number | null;
  cumulative: number | null;
  equipment: string[];
};

const HISTORY = FILES[0];
const MASTER = FILES[1];
const OPERATION = FILES[2];
const FAILURES = FILES[3];
const WORK_ORDERS = FILES[4];
const CAPACITY = FILES[5];
const TREATMENTS = FILES[6];
const TEST_LOT = FILES[7];

export function normalize(value: string | undefined): string {
  return (value ?? "").trim().replace(/^'/, "").trim();
}

export function parseCsv(text: string, file: FileName): DataRow[] {
  const parsed = Papa.parse<CsvRecord>(text.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.trim(),
  });
  if (parsed.errors.length) {
    const first = parsed.errors[0];
    throw new Error(`${file}: error CSV en fila ${first.row ?? "?"}: ${first.message}`);
  }
  return parsed.data.map((raw, index) => {
    const values = Object.fromEntries(
      Object.entries(raw).map(([key, value]) => [key, normalize(value)]),
    );
    return { file, line: index + 2, raw, values };
  });
}

export function parseDate(value: string | undefined): number | null {
  const input = normalize(value);
  if (!input) return null;
  const dmy = input.match(/^(\d{2})-(\d{2})-(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  const iso = input.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  const month = input.match(/^(\d{4})-(\d{2})$/);
  let year: number;
  let monthIndex: number;
  let day: number;
  let hour = 0;
  let minute = 0;
  let second = 0;
  if (dmy) {
    day = Number(dmy[1]);
    monthIndex = Number(dmy[2]);
    year = Number(dmy[3]);
    hour = Number(dmy[4] ?? 0);
    minute = Number(dmy[5] ?? 0);
    second = Number(dmy[6] ?? 0);
  } else if (iso) {
    year = Number(iso[1]);
    monthIndex = Number(iso[2]);
    day = Number(iso[3]);
    hour = Number(iso[4] ?? 0);
    minute = Number(iso[5] ?? 0);
    second = Number(iso[6] ?? 0);
  } else if (month) {
    year = Number(month[1]);
    monthIndex = Number(month[2]);
    day = 1;
  } else {
    return null;
  }
  const date = new Date(Date.UTC(year, monthIndex - 1, day, hour, minute, second));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== monthIndex - 1 ||
    date.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) return null;
  return date.getTime();
}

export function numberValue(value: string | undefined): number | null {
  const normalized = normalize(value);
  if (!normalized) return null;
  const parsed = Number(normalized.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function sumField(rows: DataRow[], field: string): number | null {
  const parsed = rows.map((row) => numberValue(row.values[field]));
  const numbers = parsed.filter((value): value is number => value !== null);
  return numbers.length === parsed.length ? numbers.reduce((sum, value) => sum + value, 0) : null;
}

function isClosed(row: DataRow): boolean {
  const state = normalize(row.values.Estado).toUpperCase();
  const end = parseDate(row.values.Fecha_fin);
  return ["CERRADA", "CERRADO", "CLOSED"].includes(state) && end !== null && end < Date.UTC(2026, 0, 1);
}

function createdIn2025(row: DataRow): boolean {
  const created = parseDate(row.values.Fecha_creación);
  return created !== null && created >= Date.UTC(2025, 0, 1) && created < Date.UTC(2026, 0, 1);
}

function sameBusinessRow(row: DataRow): string {
  return JSON.stringify(Object.keys(row.values).sort().map((key) => [key, row.values[key]]));
}

export type HistoryQuality = {
  received: number;
  duplicates: DataRow[];
  chronologyExcluded: DataRow[];
  treated: DataRow[];
  observations: { row: DataRow; reason: string }[];
  conflictingAlerts: string[];
  repeatedOrders: string[];
};

export function cleanHistory(rows: DataRow[]): HistoryQuality {
  const seen = new Set<string>();
  const duplicates: DataRow[] = [];
  const chronologyExcluded: DataRow[] = [];
  const treated: DataRow[] = [];
  const observations: HistoryQuality["observations"] = [];
  const orders = new Map<string, Set<string>>();
  const alertModes = new Map<string, Set<string>>();

  for (const row of rows) {
    const fingerprint = sameBusinessRow(row);
    if (seen.has(fingerprint)) {
      duplicates.push(row);
      continue;
    }
    seen.add(fingerprint);

    const { Fecha_inicio: startRaw, Fecha_fin: endRaw } = row.values;
    const start = parseDate(startRaw);
    const end = parseDate(endRaw);
    if (startRaw && !start) observations.push({ row, reason: "Fecha de inicio inválida; no participa en cálculos que exigen fecha válida." });
    if (endRaw && !end) observations.push({ row, reason: "Fecha de fin inválida; no se considera cerrada en la cohorte." });
    if (start !== null && end !== null && end < start) {
      chronologyExcluded.push(row);
      continue;
    }
    treated.push(row);
    const order = normalize(row.values.OT);
    if (order) {
      const signature = JSON.stringify(row.values);
      const set = orders.get(order) ?? new Set<string>();
      set.add(signature);
      orders.set(order, set);
    }
    const alert = normalize(row.values.Aviso);
    const mode = normalize(row.values.Modo_falla);
    if (alert && mode) {
      const set = alertModes.get(alert) ?? new Set<string>();
      set.add(mode);
      alertModes.set(alert, set);
    }
    for (const key of ["Equipo", "Aviso", "Fecha_creación", "Downtime_h", "Costo_total_CLP"]) {
      if (!normalize(row.values[key])) {
        observations.push({ row, reason: `Campo ${key} ausente; se conserva la fila y se omite solo el cálculo que lo requiere.` });
      }
    }
    const downtime = numberValue(row.values.Downtime_h);
    const duration = numberValue(row.values.Duración_OT_h);
    if (downtime !== null && duration !== null && downtime > duration) {
      observations.push({ row, reason: "Detención mayor que duración de OT; se conserva el valor registrado y se marca para revisión." });
    }
  }
  return {
    received: rows.length,
    duplicates,
    chronologyExcluded,
    treated,
    observations,
    conflictingAlerts: [...alertModes].filter(([, modes]) => modes.size > 1).map(([alert]) => alert),
    repeatedOrders: [...orders].filter(([, signatures]) => signatures.size > 1).map(([order]) => order),
  };
}

export function cohortFor(rows: DataRow[]) {
  const candidates = rows.filter((row) =>
    createdIn2025(row) &&
    normalize(row.values.Tipo_mantenimiento).toLowerCase() === "correctivo" &&
    normalize(row.values.Planificado).toLowerCase() === "no" &&
    Boolean(normalize(row.values.Aviso)),
  );
  const closed = candidates.filter(isClosed);
  const pending = candidates.filter((row) => !isClosed(row));
  const alerts = new Set(closed.map((row) => normalize(row.values.Aviso)));
  const downtime = sumField(closed, "Downtime_h");
  const cost = sumField(closed, "Costo_total_CLP");
  const pendingAlerts = new Set(pending.map((row) => normalize(row.values.Aviso)));
  return { candidates, closed, pending, alerts, downtime, cost, pendingAlerts };
}

export function operationIndicators(sources: Sources) {
  const operations = sources[OPERATION] ?? [];
  const failures = (sources[FAILURES] ?? []).filter((row) => {
    const occurred = parseDate(row.values.Fecha_hora_ocurrencia);
    return occurred !== null && occurred >= Date.UTC(2025, 0, 1) && occurred < Date.UTC(2026, 0, 1);
  });
  const assets = sources[MASTER] ?? [];
  return assets.map((asset) => {
    const equipment = normalize(asset.values.Equipo);
    const operation = operations.filter((row) => normalize(row.values.Equipo) === equipment);
    const events = failures.filter((row) => normalize(row.values.Equipo) === equipment);
    const required = sources[OPERATION] ? sumField(operation, "Horas_requeridas") : null;
    const running = sources[OPERATION] ? sumField(operation, "Horas_marcha") : null;
    const unavailable = sources[OPERATION] ? sumField(operation, "Horas_indisponibles_en_ventana") : null;
    const count = new Set(events.map((row) => normalize(row.values.Aviso)).filter(Boolean)).size;
    const confirmedCount = sources[FAILURES] ? count : null;
    return {
      equipment,
      area: normalize(asset.values.Área),
      family: normalize(asset.values.Tipo_equipo),
      failures: confirmedCount,
      running,
      required,
      unavailable,
      failureRate: running !== null && running > 0 && confirmedCount !== null ? 1000 * confirmedCount / running : null,
      mtbf: confirmedCount !== null && confirmedCount > 0 && running !== null ? running / confirmedCount : null,
      availability: required !== null && required > 0 && unavailable !== null ? (required - unavailable) / required : null,
    };
  });
}

export function maintenanceSummary(rows: DataRow[]) {
  const eligible = rows.filter((row) =>
    createdIn2025(row) &&
    isClosed(row) &&
    normalize(row.values.Tipo_mantenimiento) !== "",
  );
  const types = [...new Set(eligible.map((row) => normalize(row.values.Tipo_mantenimiento)))].sort((a, b) => a.localeCompare(b, "es"));
  const summaries = types.map((type) => {
    const records = eligible.filter((row) => normalize(row.values.Tipo_mantenimiento) === type);
    return {
      type,
      orders: new Set(records.map((row) => normalize(row.values.OT)).filter(Boolean)).size,
      downtime: sumField(records, "Downtime_h"),
      laborHours: sumField(records, "Horas_mano_obra"),
      cost: sumField(records, "Costo_total_CLP"),
    };
  });
  const totalCost = summaries.every((row) => row.cost !== null)
    ? summaries.reduce((sum, row) => sum + (row.cost ?? 0), 0)
    : null;
  return summaries.map((row) => ({
    ...row,
    costShare: totalCost !== null && totalCost > 0 && row.cost !== null ? row.cost / totalCost : null,
  }));
}

export function filteredCohort(rows: DataRow[], filters: Filters): DataRow[] {
  return cohortFor(rows).closed.filter((row) => {
    const values = row.values;
    return (!filters.area || normalize(values.Área) === filters.area) &&
      (!filters.family || normalize(values.Tipo_equipo) === filters.family) &&
      (!filters.equipment || normalize(values.Equipo) === filters.equipment);
  });
}

export function pareto(rows: DataRow[]): ParetoRow[] {
  const byMode = new Map<string, { alerts: Set<string>; downtime: number; cost: number; downtimeComplete: boolean; costComplete: boolean; equipment: Set<string> }>();
  const alertModes = new Map<string, Set<string>>();
  rows.forEach((row) => {
    const alert = normalize(row.values.Aviso);
    const mode = normalize(row.values.Modo_falla);
    if (alert && mode) {
      const modes = alertModes.get(alert) ?? new Set<string>();
      modes.add(mode);
      alertModes.set(alert, modes);
    }
  });
  const conflictingAlerts = new Set([...alertModes].filter(([, modes]) => modes.size > 1).map(([alert]) => alert));
  for (const row of rows) {
    if (conflictingAlerts.has(normalize(row.values.Aviso))) continue;
    const mode = normalize(row.values.Modo_falla) || "Sin modo informado";
    const item = byMode.get(mode) ?? { alerts: new Set<string>(), downtime: 0, cost: 0, downtimeComplete: true, costComplete: true, equipment: new Set<string>() };
    const alert = normalize(row.values.Aviso);
    if (alert) item.alerts.add(alert);
    const downtime = numberValue(row.values.Downtime_h);
    const cost = numberValue(row.values.Costo_total_CLP);
    if (downtime === null) item.downtimeComplete = false;
    else item.downtime += downtime;
    if (cost === null) item.costComplete = false;
    else item.cost += cost;
    const equipment = normalize(row.values.Equipo);
    if (equipment) item.equipment.add(equipment);
    byMode.set(mode, item);
  }
  const records = [...byMode].map(([mode, item]) => ({
    mode, alerts: item.alerts.size,
    downtime: item.downtimeComplete ? item.downtime : null,
    cost: item.costComplete ? item.cost : null,
    equipment: [...item.equipment],
    cumulative: 0,
  }));
  return sortedPareto(records, "alerts");
}

export function sortedPareto(rows: ParetoRow[], criterion: "alerts" | "downtime" | "cost"): ParetoRow[] {
  const values = rows.map((row) => row[criterion]);
  const complete = values.every((value) => value !== null);
  const total = complete ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
  let accumulated = 0;
  return [...rows].sort((a, b) => (b[criterion] ?? Number.NEGATIVE_INFINITY) - (a[criterion] ?? Number.NEGATIVE_INFINITY) || a.mode.localeCompare(b.mode, "es"))
    .map((row) => {
      if (total === null || row[criterion] === null) return { ...row, cumulative: null };
      accumulated += row[criterion];
      return { ...row, cumulative: total ? accumulated / total : 0 };
    });
}

export function jackKnife(rows: ParetoRow[]) {
  const totalAlerts = rows.reduce((sum, row) => sum + row.alerts, 0);
  const downtimeValues = rows.map((row) => row.downtime);
  const totalDowntime = downtimeValues.every((value) => value !== null)
    ? downtimeValues.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : null;
  const cuts = { frequency: rows.length ? totalAlerts / rows.length : null, downtime: totalAlerts && totalDowntime !== null ? totalDowntime / totalAlerts : null };
  const points = rows.map((row) => {
    const meanDowntime = row.downtime !== null && row.alerts > 0 ? row.downtime / row.alerts : null;
    const representable = meanDowntime !== null && row.alerts > 0 && meanDowntime > 0;
    const highFrequency = cuts.frequency !== null && row.alerts >= cuts.frequency;
    const highDowntime = cuts.downtime !== null && meanDowntime !== null && row.alerts > 0 && meanDowntime >= cuts.downtime;
    return {
      ...row,
      meanDowntime,
      representable,
      quadrant: !representable ? "No representable" : highFrequency ? (highDowntime ? "Agudo y crónico" : "Crónico") : (highDowntime ? "Agudo" : "Bajo ambos cortes"),
    };
  });
  return { cuts, points, notRepresentable: points.filter((point) => !point.representable) };
}

export function criticality(sources: Sources) {
  const assets = sources[MASTER] ?? [];
  const events = sources[FAILURES] ?? [];
  return assets.map((asset) => {
    const equipment = normalize(asset.values.Equipo);
    const mode = normalize(asset.values.Modo_escenario);
    const observedCount = events.filter((event) =>
      normalize(event.values.Equipo) === equipment &&
      normalize(event.values.Modo_falla) === mode &&
      (parseDate(event.values.Fecha_hora_ocurrencia) ?? 0) >= Date.UTC(2025, 0, 1) &&
      (parseDate(event.values.Fecha_hora_ocurrencia) ?? 0) < Date.UTC(2026, 0, 1),
    ).length;
    const count = sources[FAILURES] ? observedCount : null;
    const frequencyLevel = count === null ? null : count === 0 ? 1 : count === 1 ? 2 : count === 2 ? 3 : count <= 4 ? 4 : 5;
    const severities = ["Seguridad_1_a_5", "Ambiente_1_a_5", "Producción_1_a_5"].map((key) => numberValue(asset.values[key]));
    const severity = severities.every((value) => value !== null) ? Math.max(...severities.filter((value): value is number => value !== null)) : null;
    const risk = frequencyLevel !== null && severity !== null ? frequencyLevel * severity : null;
    return {
      equipment, mode, count, frequencyLevel, severity, risk,
      className: risk === null ? "No estimable" : risk <= 4 ? "Bajo" : risk <= 9 ? "Medio" : risk <= 15 ? "Alto" : "Crítico",
      escalation: severities[0] === null || severities[1] === null ? null : severities[0] === 5 || severities[1] === 5,
      originalClass: normalize(asset.values.Criticidad),
    };
  });
}

export function backlog(sources: Sources) {
  const orders = sources[WORK_ORDERS] ?? [];
  const capacity = sources[CAPACITY] ?? [];
  const specialties = new Set([...orders.map((row) => normalize(row.values.Especialidad)), ...capacity.map((row) => normalize(row.values.Especialidad))]);
  const bySpecialty = [...specialties].map((specialty) => {
    const items = orders.filter((row) => normalize(row.values.Especialidad) === specialty);
    const total = sumField(items, "HH_pendientes");
    const readyItems = items.filter((row) => ["Materiales_listos", "Permisos_listos", "Alcance_listo"].every((key) => normalize(row.values[key]).toLowerCase() === "sí"));
    const ready = sumField(readyItems, "HH_pendientes");
    const capacityRows = capacity.filter((row) => normalize(row.values.Especialidad) === specialty);
    const weeklyCapacity = capacityRows.length ? sumField(capacityRows, "Capacidad_neta_HH") : null;
    return {
      specialty, total, ready, weeklyCapacity,
      totalWeeks: weeklyCapacity !== null && weeklyCapacity > 0 && total !== null ? total / weeklyCapacity : null,
      readyWeeks: weeklyCapacity !== null && weeklyCapacity > 0 && ready !== null ? ready / weeklyCapacity : null,
      orders: items.length, readyOrders: readyItems.length,
    };
  });
  const total = bySpecialty.every((row) => row.total !== null) ? bySpecialty.reduce((sum, row) => sum + (row.total ?? 0), 0) : null;
  const ready = bySpecialty.every((row) => row.ready !== null) ? bySpecialty.reduce((sum, row) => sum + (row.ready ?? 0), 0) : null;
  return { bySpecialty, total, ready };
}

export type ScheduledOrder = {
  id: string;
  issues: string[];
  hours: number | null;
  specialty: string;
  date: string;
  startMinutes: number | null;
  endMinutes: number | null;
  technicians: number | null;
};

export function scheduleOrders(sources: Sources, selected: string[]): ScheduledOrder[] {
  const orders = sources[WORK_ORDERS] ?? [];
  const capacity = sources[CAPACITY] ?? [];
  const chosen = orders.filter((row) => selected.includes(normalize(row.values.OT_simulada)));
  const results = chosen.map((row) => {
    const id = normalize(row.values.OT_simulada);
    const date = normalize(row.values.Fecha_ventana);
    const specialty = normalize(row.values.Especialidad);
    const start = normalize(row.values.Desde);
    const end = normalize(row.values.Hasta);
    const duration = numberValue(row.values.Duracion_h);
    const technicians = numberValue(row.values.Tecnicos_simultaneos);
    const issues: string[] = [];
    if (!["Materiales_listos", "Permisos_listos", "Alcance_listo"].every((key) => normalize(row.values[key]).toLowerCase() === "sí")) {
      issues.push("OT no preparada (alcance, materiales o permisos).");
    }
    if (date < "2026-01-05" || date > "2026-01-09") issues.push("Fuera de la semana del 5 al 9 de enero.");
    if (normalize(row.values.Fecha_limite) && date > normalize(row.values.Fecha_limite)) issues.push("Incumple la fecha límite.");
    const startMatch = start.match(/^(\d{2}):(\d{2})$/);
    const endMatch = end.match(/^(\d{2}):(\d{2})$/);
    const startMinutes = startMatch ? Number(startMatch[1]) * 60 + Number(startMatch[2]) : null;
    const endMinutes = endMatch ? Number(endMatch[1]) * 60 + Number(endMatch[2]) : null;
    if (duration === null) issues.push("Duración ausente: HH no estimables.");
    if (technicians === null) issues.push("Técnicos simultáneos ausentes: carga no estimable.");
    if (startMinutes === null || endMinutes === null) issues.push("Ventana horaria inválida o ausente.");
    if (duration !== null && startMinutes !== null && endMinutes !== null &&
      (startMinutes < 480 || endMinutes > 960 || endMinutes - startMinutes < duration * 60)) {
      issues.push("La ventana no permite la duración continua dentro del turno 08:00–16:00.");
    }
    return {
      id, issues,
      hours: technicians !== null && duration !== null ? technicians * duration : null,
      specialty, date, startMinutes, endMinutes, technicians,
    };
  });
  for (const item of results) {
    const overlapping = results.filter((other) =>
      other.date === item.date &&
      other.specialty === item.specialty &&
      other.startMinutes !== null && item.endMinutes !== null &&
      other.endMinutes !== null && item.startMinutes !== null &&
      other.startMinutes < item.endMinutes &&
      other.endMinutes > item.startMinutes,
    );
    const capacityRows = capacity.filter((row) =>
      normalize(row.values.Fecha) === item.date && normalize(row.values.Especialidad) === item.specialty,
    );
    const missingTechnicians = overlapping.some((other) => other.technicians === null);
    const concurrent = missingTechnicians ? null : overlapping.reduce((sum, other) => sum + (other.technicians ?? 0), 0);
    const maxima = capacityRows.map((row) => numberValue(row.values.Max_tecnicos_simultaneos));
    const allowedTechs = capacityRows.length && maxima.every((value) => value !== null)
      ? Math.max(...maxima.filter((value): value is number => value !== null))
      : null;
    if (allowedTechs === null) item.issues.push("Capacidad de técnicos ausente para esta fecha/especialidad.");
    else if (concurrent === null) item.issues.push("Concurrencia no estimable: falta dotación de una OT.");
    else if (concurrent > allowedTechs) {
      item.issues.push(`Concurrencia ${concurrent} técnicos supera el máximo diario ${allowedTechs}.`);
    }
    const dailyOrders = results.filter((other) => other.date === item.date && other.specialty === item.specialty);
    const dailyHours = dailyOrders.every((other) => other.hours !== null)
      ? dailyOrders.reduce((sum, other) => sum + (other.hours ?? 0), 0)
      : null;
    const dailyCapacity = capacityRows.length ? sumField(capacityRows, "Capacidad_neta_HH") : null;
    if (dailyCapacity === null) item.issues.push("Capacidad neta ausente: carga diaria no verificable.");
    else if (dailyHours === null) item.issues.push("Carga diaria no estimable: faltan HH de una OT.");
    else if (dailyHours > dailyCapacity) item.issues.push(`Carga diaria ${decimalForSchedule(dailyHours)} HH supera ${decimalForSchedule(dailyCapacity)} HH netas.`);
  }
  return results;
}

function decimalForSchedule(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
}

export function economics(sources: Sources, equipment: string) {
  const treatments = (sources[TREATMENTS] ?? []).filter((row) => normalize(row.values.Equipo) === equipment);
  const history = (sources[HISTORY] ?? []).filter((row) => normalize(row.values.Equipo) === equipment);
  const quality = cleanHistory(history);
  const cohort = cohortFor(quality.treated).closed;
  return treatments.map((treatment) => {
    const mode = normalize(treatment.values.Modo_escenario);
    const records = cohort.filter((row) => normalize(row.values.Modo_falla) === mode);
    const conflictingRecords = records.some((row) => quality.conflictingAlerts.includes(normalize(row.values.Aviso)));
    const h0 = sources[HISTORY] && !conflictingRecords ? sumField(records, "Downtime_h") : null;
    const c0 = sources[HISTORY] && !conflictingRecords ? sumField(records, "Costo_total_CLP") : null;
    const rf = numberValue(treatment.values.Reduccion_frecuencia_fraccion);
    const rd = numberValue(treatment.values.Reduccion_detencion_media_fraccion);
    const productive = numberValue(treatment.values.Fraccion_detencion_con_perdida_productiva);
    const margin = numberValue(treatment.values.Margen_perdido_CLP_por_h);
    const treatmentCost = numberValue(treatment.values.Costo_anual_tratamiento_CLP);
    const calculation = economicCalculation({ h0, c0, rf, rd, productive, margin, treatmentCost });
    return { equipment, mode, h0, c0, rf, rd, productive, margin, treatmentCost, ...calculation, records };
  });
}

export function economicCalculation(input: {
  h0: number | null;
  c0: number | null;
  rf: number | null;
  rd: number | null;
  productive: number | null;
  margin: number | null;
  treatmentCost: number | null;
}) {
  const { h0, c0, rf, rd, productive, margin, treatmentCost } = input;
  const missing = Object.entries(input).filter(([, value]) => value === null).map(([field]) => field);
  if (missing.length) {
    return { h1: null, l0: null, l1: null, net: null, error: `No estimable: falta(n) ${missing.join(", ")}.` };
  }
  if ([rf, rd, productive].some((value) => value !== null && (value < 0 || value > 1))) {
    return { h1: null, l0: null, l1: null, net: null, error: "Las fracciones rᶠ, rᵈ y s deben estar entre 0 y 1." };
  }
  if (h0 === null || c0 === null || rf === null || rd === null || productive === null || margin === null || treatmentCost === null) {
    return { h1: null, l0: null, l1: null, net: null, error: "Entradas incompletas." };
  }
  const h1 = h0 * (1 - rf) * (1 - rd);
  const l0 = c0 + productive * h0 * margin;
  const l1 = c0 * (1 - rf) + productive * h1 * margin;
  return { h1, l0, l1, net: l0 - l1 - treatmentCost, error: null };
}

export function sourceLabel(source: FileName): string {
  return source;
}

export const FILE_KEYS = { HISTORY, MASTER, OPERATION, FAILURES, WORK_ORDERS, CAPACITY, TREATMENTS, TEST_LOT };
