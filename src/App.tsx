import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import {
  backlog, cleanHistory, cohortFor, criticality, economicCalculation, economics, FILES, filteredCohort, jackKnife,
  maintenanceSummary, operationIndicators, parseCsv, pareto, parseDate, numberValue, normalize, scheduleOrders, sortedPareto,
  type CsvRecord, type DataRow, type FileName, type Filters, type ParetoRow, type Sources,
} from "./engine";

type View = "Resumen" | "Datos" | "Indicadores" | "Malos actores" | "Criticidad y RCM" | "Planificación" | "Economía" | "Validación";
type Decision = {
  id: string;
  functionStandard: string;
  mode: string;
  functionalFailure: string;
  effect: string;
  consequence: string;
  controls: string;
  source: string;
  rcmQuestions: string;
  output: string;
  action: string;
  interval: string;
  validation: string;
};
type Project = { schemaVersion: number; sources: Sources; decisions: Decision[]; selectedOrders: string[]; lotIncluded: boolean };

const NAV: View[] = ["Resumen", "Datos", "Indicadores", "Malos actores", "Criticidad y RCM", "Planificación", "Economía", "Validación"];
const EXPECTED = {
  base: { received: 1587, duplicates: 0, treated: 1481, alerts: 327, downtime: 2580.5, cost: 511950484, modes: 42, pending: 55 },
  lot: { received: 1591, duplicates: 1, treated: 1484, alerts: 328, downtime: 2586.5, cost: 513150484, modes: 42, pending: 56 },
};
const EXCEL_REFERENCES = {
  failureRate: 2.361275089,
  availability: 0.969092466,
  readyWeeks: { Mecánica: 0.433333333, Eléctrica: 0.233333333, Instrumentación: 0.233333333 },
  jackFrequency: 7.785714286,
  jackDowntime: 7.891437309,
  jackFrequencyLot: 328 / 42,
  jackDowntimeLot: 2586.5 / 328,
  leaders: ["Temperatura rodamiento alta", "Vibración alta", "Temperatura rodamiento alta"],
  routes: [
    "O1=No: sin P-F acreditado; O2=No: sin relación con edad; O3=No: sin intervalo sustentado. Salida: sin tarea proactiva programada.",
    "O1=Sí provisional bajo S01-S03: tarea a condición. La salida definitiva requiere validar detectabilidad y P-F.",
  ],
};
const emptyFilters: Filters = { area: "", family: "", equipment: "" };
const defaultDecisions: Decision[] = [
  {
    id: "M-01", functionStandard: "Impulsar solución de lavado al circuito de recirculación. Estándar: 85 m³/h a 4,0–4,5 bar.",
    mode: "Cavitación", functionalFailure: "No mantener el caudal o la presión de lavado requeridos.",
    effect: "La perturbación en succión puede reducir el caudal de recirculación y deteriorar superficies. Ruido y vibración son indicios por comprobar.",
    consequence: "Operacional, bajo contexto S00. El efecto no acredita un intervalo P-F.",
    controls: "Redundancia parcial. No se acredita vigilancia eficaz de precursores en los datos recibidos.",
    source: "Excel de referencia · Criticidad_FMECA, fila 16; escenario y avisos del maestro/CMMS.",
    rcmQuestions: "H=Sí; S=No; E=No; O=Sí, bajo S00. O1=No: sin P-F acreditado; O2=No: sin relación con edad; O3=No: sin intervalo sustentado. Salida: sin tarea proactiva programada.",
    output: "Sin tarea proactiva programada. Acción por defecto operacional; someter cambios de succión/régimen a ingeniería.",
    action: "TF-01: inspeccionar succión y restricciones, medir condiciones y emitir diagnóstico. Someter corrección de régimen a ingeniería.",
    interval: "Ventana del 05/01/2026 y ante repetición del evento. Sin periodicidad preventiva acreditada.",
    validation: "Registrar presión de succión, caudal, condiciones de operación, curva de bomba y datos del sistema; ingeniería define el cambio.",
  },
  {
    id: "M-02", functionStandard: "Impulsar solución de lavado al circuito de recirculación. Estándar: 85 m³/h a 4,0–4,5 bar.",
    mode: "Temperatura rodamiento alta", functionalFailure: "Pérdida parcial o total de capacidad de impulsión por indisponibilidad del conjunto rotativo.",
    effect: "Se plantea degradación del apoyo y eventual detención. Lubricación o desalineación son hipótesis, no causas demostradas.",
    consequence: "Operacional, bajo contexto S00. Estudiar una señal de deterioro con margen para actuar.",
    controls: "Redundancia parcial. No se acredita sensor, alarma ni límite específico de fabricante en los adjuntos.",
    source: "Excel de referencia · Criticidad_FMECA, fila 17; avisos del piloto. Detectabilidad/P-F son hipótesis S01–S03.",
    rcmQuestions: "H=Sí; S=No; E=No; O=Sí, bajo S00. O1=Sí provisional bajo S01-S03: tarea a condición. La salida definitiva requiere validar detectabilidad y P-F.",
    output: "Tarea a condición propuesta, sujeta a validación técnica. No se acredita eficacia con los datos CMMS.",
    action: "Levantar temperatura y vibración del apoyo en condición comparable y revisar lubricación. Validar señal y límite antes de convertir el piloto en rutina.",
    interval: "Cada 8 h durante el piloto; ante alarma o desvío. Provisional; confirmar P-F, margen y límites del fabricante.",
    validation: "Medir tendencia y obtener límites de fabricante. S01=48 h P-F, S02=8 h de respuesta y S03=8 h de intervalo son supuestos didácticos, no medidos.",
  },
];
const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 0 });
const asNum = (value: number | null | undefined, digits = 2) => value === null || value === undefined ? "No estimable" : new Intl.NumberFormat("es-CL", { maximumFractionDigits: digits }).format(value);
const fileTitle = (name: FileName) => name.replace(/^\d+_/, "").replace(/\.csv$/i, "").replaceAll("_", " ");
const sumRows = (rows: DataRow[], field: string): number | null => {
  const values = rows.map((row) => numberValue(row.values[field]));
  return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
};

function download(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function loadDefaultSources(): Promise<Sources> {
  const entries = await Promise.all(FILES.map(async (file) => {
    const response = await fetch(`${import.meta.env.BASE_URL}data/${file}`);
    if (!response.ok) throw new Error(`No se pudo cargar ${file} (${response.status}).`);
    return [file, parseCsv(await response.text(), file)] as const;
  }));
  return Object.fromEntries(entries) as Sources;
}

function loadSaved<T>(key: string, fallback: T): T {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) as T : fallback;
  } catch (cause) {
    console.warn(`No se pudo restaurar el estado local "${key}".`, cause);
    return fallback;
  }
}

function Stat({ label, value, note, tone = "" }: { label: string; value: string; note: string; tone?: string }) {
  return <article className={`stat ${tone}`}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>;
}

function DataTable({ headers, rows, empty = "Sin registros para mostrar." }: { headers: string[]; rows: React.ReactNode[][]; empty?: string }) {
  return <div className="table-wrap">{rows.length ? <table><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table> : <p className="empty">{empty}</p>}</div>;
}

function ParetoChart({ data, criterion }: { data: ParetoRow[]; criterion: "alerts" | "downtime" | "cost" }) {
  const sorted = sortedPareto(data, criterion);
  const shown = sorted.slice(0, 12);
  const max = Math.max(1, ...shown.map((row) => row[criterion] ?? 0));
  const width = 760;
  const height = 330;
  const left = 44;
  const right = 42;
  const top = 18;
  const bottom = 115;
  const chartHeight = height - top - bottom;
  const slot = (width - left - right) / Math.max(1, shown.length);
  const points = shown.flatMap((row, index) => {
    if (row.cumulative === null) return [];
    return [`${left + slot * (index + 0.5)},${top + chartHeight * (1 - row.cumulative)}`];
  }).join(" ");
  return <div className="chart-scroll"><svg className="pareto-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Gráfico Pareto; la línea muestra el porcentaje acumulado">
    {[0, 0.25, 0.5, 0.75, 1].map((ratio) => <g key={ratio}><line x1={left} x2={width - right} y1={top + chartHeight * ratio} y2={top + chartHeight * ratio} className="gridline" /><text x={left - 8} y={top + chartHeight * ratio + 4} textAnchor="end" className="axis-label">{integer.format(max * (1 - ratio))}</text><text x={width - right + 6} y={top + chartHeight * ratio + 4} className="axis-label">{Math.round((1 - ratio) * 100)}%</text></g>)}
    {shown.map((row, index) => {
      const value = row[criterion];
      const barHeight = value === null ? 0 : value / max * chartHeight;
      return <g key={row.mode}><title>{`${row.mode}: ${asNum(value)}`}</title>{value !== null && <rect x={left + slot * index + slot * 0.18} y={top + chartHeight - barHeight} width={slot * 0.64} height={barHeight} rx="4" className="bar" />}<text transform={`translate(${left + slot * (index + 0.5)},${top + chartHeight + 10}) rotate(48)`} className="axis-label">{row.mode.slice(0, 24)}</text></g>;
    })}
    {points && <polyline points={points} fill="none" className="pareto-line" />}
  </svg></div>;
}

function JackKnifeChart({ data }: { data: ReturnType<typeof jackKnife> }) {
  const plotted = data.points.filter((point) => point.representable && point.meanDowntime !== null);
  const width = 760;
  const height = 390;
  const left = 68;
  const top = 22;
  const right = 25;
  const bottom = 52;
  const xValues = plotted.map((point) => point.alerts);
  const yValues = plotted.map((point) => point.meanDowntime ?? 0);
  const minX = Math.min(1, ...xValues);
  const maxX = Math.max(2, ...xValues);
  const minY = Math.min(0.1, ...yValues);
  const maxY = Math.max(1, ...yValues);
  const x = (value: number) => left + (Math.log10(value) - Math.log10(minX)) / (Math.log10(maxX) - Math.log10(minX) || 1) * (width - left - right);
  const y = (value: number) => height - bottom - (Math.log10(value) - Math.log10(minY)) / (Math.log10(maxY) - Math.log10(minY) || 1) * (height - top - bottom);
  const colors: Record<string, string> = { "Agudo y crónico": "#b5473c", "Crónico": "#c47a21", "Agudo": "#386a8b", "Bajo ambos cortes": "#748394" };
  return <div className="chart-scroll"><svg className="jack-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Jack Knife con ejes logarítmicos">
    <line x1={left} x2={width - right} y1={height - bottom} y2={height - bottom} className="axis" /><line x1={left} x2={left} y1={top} y2={height - bottom} className="axis" />
    {data.cuts.frequency !== null && data.cuts.frequency >= minX && data.cuts.frequency <= maxX && <line x1={x(data.cuts.frequency)} x2={x(data.cuts.frequency)} y1={top} y2={height - bottom} className="cut-line" />}
    {data.cuts.downtime !== null && data.cuts.downtime >= minY && data.cuts.downtime <= maxY && <line x1={left} x2={width - right} y1={y(data.cuts.downtime)} y2={y(data.cuts.downtime)} className="cut-line" />}
    {plotted.map((point) => <g key={point.mode}><title>{`${point.mode}: ${point.alerts} avisos · ${asNum(point.meanDowntime)} h/aviso · ${point.quadrant}`}</title><circle cx={x(point.alerts)} cy={y(point.meanDowntime ?? 0)} r="5" fill={colors[point.quadrant]} /><text x={x(point.alerts) + 7} y={y(point.meanDowntime ?? 0) - 6} className="point-label">{point.mode.slice(0, 21)}</text></g>)}
    <text x={width / 2} y={height - 5} textAnchor="middle" className="axis-title">Avisos únicos por modo · escala logarítmica</text><text transform={`translate(16 ${height / 2}) rotate(-90)`} textAnchor="middle" className="axis-title">Detención media (h/aviso) · escala logarítmica</text>
  </svg></div>;
}

function MonthlyChart({ data }: { data: { month: string; alerts: number; downtime: number | null }[] }) {
  const width = 760;
  const height = 220;
  const left = 40;
  const right = 28;
  const top = 14;
  const bottom = 34;
  const chartHeight = height - top - bottom;
  const slot = (width - left - right) / Math.max(1, data.length);
  const maxAlerts = Math.max(1, ...data.map((row) => row.alerts));
  const hours = data.map((row) => row.downtime);
  const maxHours = Math.max(1, ...hours.filter((value): value is number => value !== null));
  const line = data.flatMap((row, index) => row.downtime === null ? [] : [
    `${left + slot * (index + 0.5)},${top + chartHeight * (1 - row.downtime / maxHours)}`,
  ]).join(" ");
  return <div className="chart-scroll"><svg className="monthly-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Avisos y detención mensual por fecha de creación de OT">
    {[0, 0.5, 1].map((ratio) => <g key={ratio}><line x1={left} x2={width - right} y1={top + chartHeight * ratio} y2={top + chartHeight * ratio} className="gridline" /><text x={left - 7} y={top + chartHeight * ratio + 3} textAnchor="end" className="axis-label">{Math.round(maxAlerts * (1 - ratio))}</text><text x={width - right + 5} y={top + chartHeight * ratio + 3} className="axis-label">{decimal.format(maxHours * (1 - ratio))}</text></g>)}
    {data.map((row, index) => {
      const barHeight = row.alerts / maxAlerts * chartHeight;
      return <g key={row.month}><title>{`${row.month}: ${row.alerts} avisos · ${asNum(row.downtime)} h`}</title><rect x={left + slot * index + slot * 0.2} y={top + chartHeight - barHeight} width={slot * 0.6} height={barHeight} rx="3" className="bar" /><text x={left + slot * (index + 0.5)} y={height - 10} textAnchor="middle" className="axis-label">{row.month.slice(5)}</text></g>;
    })}
    {line && <polyline points={line} fill="none" className="pareto-line" />}
    <text x={left} y={height - 1} className="axis-label">Avisos (izq.)</text><text x={width - right} y={height - 1} textAnchor="end" className="axis-label">Detención (h, der.)</text>
  </svg></div>;
}

function App() {
  const [view, setView] = useState<View>("Resumen");
  const [sources, setSources] = useState<Sources>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [lotIncluded, setLotIncluded] = useState(false);
  const [paretoCriterion, setParetoCriterion] = useState<"alerts" | "downtime" | "cost">("alerts");
  const [selectedEquipment, setSelectedEquipment] = useState("");
  const [decisions, setDecisions] = useState<Decision[]>(() => loadSaved("ga-decisions-v1", defaultDecisions));
  const [selectedOrders, setSelectedOrders] = useState<string[]>(() => loadSaved("ga-selected-orders-v1", ["TF-01", "TF-05", "TF-07", "TF-10"]));
  const [assumptionOverrides, setAssumptionOverrides] = useState<Record<string, Record<string, string>>>(() => loadSaved("ga-economics-v1", {}));
  const fileInput = useRef<HTMLInputElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const historyName = FILES[0];
  const historySource = sources[historyName] ?? [];
  const lot = sources[FILES[7]] ?? [];
  const allHistory = lotIncluded ? [...historySource, ...lot] : historySource;
  const quality = useMemo(() => cleanHistory(allHistory), [allHistory]);
  const analysis = useMemo(() => {
    const cohort = filteredCohort(quality.treated, filters);
    const modeRows = pareto(cohort);
    return { cohort, modeRows, jack: jackKnife(modeRows) };
  }, [quality.treated, filters]);
  const cohortSummary = useMemo(() => {
    return cohortFor(quality.treated);
  }, [quality.treated]);
  const scopedAlerts = new Set(analysis.cohort.map((row) => normalize(row.values.Aviso))).size;
  const scopedDowntime = sumRows(analysis.cohort, "Downtime_h");
  const scopedCost = sumRows(analysis.cohort, "Costo_total_CLP");
  const monthlyTrend = useMemo(() => Array.from({ length: 12 }, (_, index) => {
    const month = `2025-${String(index + 1).padStart(2, "0")}`;
    const rows = analysis.cohort.filter((row) => {
      const created = parseDate(row.values.Fecha_creación);
      return created !== null && new Date(created).toISOString().slice(0, 7) === month;
    });
    return {
      month,
      alerts: new Set(rows.map((row) => normalize(row.values.Aviso))).size,
      downtime: sumRows(rows, "Downtime_h"),
    };
  }), [analysis.cohort]);
  const operation = useMemo(() => operationIndicators(sources), [sources]);
  const maintenanceTypes = useMemo(() => maintenanceSummary(quality.treated), [quality.treated]);
  const risk = useMemo(() => criticality(sources), [sources]);
  const backlogData = useMemo(() => backlog(sources), [sources]);
  const assets = sources[FILES[1]] ?? [];
  const workOrders = sources[FILES[4]] ?? [];
  const capacityRows = sources[FILES[5]] ?? [];
  const capacityTotal = capacityRows.length ? sumRows(capacityRows, "Capacidad_neta_HH") : null;
  const loadedFiles = FILES.filter((file) => Boolean(sources[file]));
  const historyAvailable = Boolean(sources[historyName]);

  useEffect(() => {
    let active = true;
    loadDefaultSources().then((loaded) => {
      if (!active) return;
      setSources(loaded);
      setSelectedEquipment(normalize(loaded[FILES[1]]?.[0]?.values.Equipo));
      setLoading(false);
    }).catch((cause: unknown) => {
      if (active) {
        setError(cause instanceof Error ? cause.message : "No se pudo cargar el caso de ejemplo.");
        setLoading(false);
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => { localStorage.setItem("ga-decisions-v1", JSON.stringify(decisions)); }, [decisions]);
  useEffect(() => { localStorage.setItem("ga-selected-orders-v1", JSON.stringify(selectedOrders)); }, [selectedOrders]);
  useEffect(() => { localStorage.setItem("ga-economics-v1", JSON.stringify(assumptionOverrides)); }, [assumptionOverrides]);

  const reload = async () => {
    setLoading(true);
    setError("");
    try {
      setSources(await loadDefaultSources());
      setLotIncluded(false);
      setFilters(emptyFilters);
      setNotice("Caso de ejemplo restaurado.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo restaurar el caso.");
    } finally {
      setLoading(false);
    }
  };

  const importCsvFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    if (!files.length) return;
    setError("");
    const loaded: Sources = {};
    for (const file of files) {
      const expectedName = FILES.find((name) => name.toLowerCase() === file.name.toLowerCase());
      if (!expectedName) {
        setError(`Archivo no reconocido: ${file.name}. Usa los nombres originales de los ocho CSV.`);
        continue;
      }
      try {
        loaded[expectedName] = parseCsv(await file.text(), expectedName);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : `No se pudo leer ${file.name}.`);
      }
    }
    if (Object.keys(loaded).length) {
      setSources((current) => ({ ...current, ...loaded }));
      setNotice(`${Object.keys(loaded).length} archivo(s) importado(s). Las fuentes no seleccionadas conservaron su versión actual.`);
      if (loaded[FILES[7]]) setLotIncluded(true);
    }
    event.target.value = "";
  };

  const exportProject = () => {
    const project: Project = { schemaVersion: 1, sources, decisions, selectedOrders, lotIncluded };
    download("proyecto-gestion-activos.json", JSON.stringify(project, null, 2), "application/json");
  };

  const importProject = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const candidate = JSON.parse(await file.text()) as Partial<Project>;
      if (candidate.schemaVersion !== 1 || !candidate.sources || !Array.isArray(candidate.decisions) || !Array.isArray(candidate.selectedOrders)) {
        throw new Error("Estructura incompatible: se espera un proyecto con esquema versión 1.");
      }
      const checked: Sources = {};
      for (const [name, rows] of Object.entries(candidate.sources)) {
        if (!FILES.includes(name as FileName) || !Array.isArray(rows) || !rows.every((row) =>
          row && typeof row === "object" &&
          row.file === name && Number.isInteger(row.line) &&
          typeof row.raw === "object" && row.raw !== null &&
          typeof row.values === "object" && row.values !== null &&
          Object.values(row.raw).every((value) => typeof value === "string") &&
          Object.values(row.values).every((value) => typeof value === "string"),
        )) {
          throw new Error(`Fuente inválida en el proyecto: ${name}.`);
        }
        checked[name as FileName] = rows as DataRow[];
      }
      const decisionFields: (keyof Decision)[] = ["id", "functionStandard", "mode", "functionalFailure", "effect", "consequence", "controls", "source", "rcmQuestions", "output", "action", "interval", "validation"];
      if (!candidate.decisions.every((decision) => decision && decisionFields.every((field) => typeof decision[field] === "string")) ||
        !candidate.selectedOrders.every((id) => typeof id === "string")) {
        throw new Error("El proyecto contiene decisiones o identificadores de programa inválidos.");
      }
      setSources(checked);
      setDecisions(candidate.decisions);
      setSelectedOrders(candidate.selectedOrders);
      setLotIncluded(Boolean(candidate.lotIncluded));
      setNotice("Proyecto importado y validado.");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo abrir el proyecto.");
    } finally {
      event.target.value = "";
    }
  };

  const exportCohort = () => download(
    "cohorte_correctiva_filtrada.csv",
    Papa.unparse(analysis.cohort.map((row) => ({ ...row.values, archivo_origen: row.file, fila_origen: row.line }))),
    "text/csv;charset=utf-8",
  );

  const filterOptions = {
    area: [...new Set(quality.treated.map((row) => normalize(row.values.Área)).filter(Boolean))].sort(),
    family: [...new Set(quality.treated.map((row) => normalize(row.values.Tipo_equipo)).filter(Boolean))].sort(),
    equipment: [...new Set(quality.treated.map((row) => normalize(row.values.Equipo)).filter(Boolean))].sort(),
  };

  const schedule = useMemo(() => scheduleOrders(sources, selectedOrders), [sources, selectedOrders]);

  const updateDecision = (index: number, key: keyof Decision, value: string) => {
    setDecisions((current) => current.map((decision, i) => i === index ? { ...decision, [key]: value } : decision));
  };

  if (loading) return <div className="loading">Cargando datos locales del caso…</div>;

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setView("Resumen"); }}><span className="brand-mark">GA</span><span>Gestión de activos<small>CMMS · plataforma docente</small></span></a>
      <div className="nav-label">ESPACIO DE TRABAJO</div>
      <nav aria-label="Navegación principal">{NAV.map((item, index) => <button key={item} className={`nav-item ${view === item ? "active" : ""}`} onClick={() => setView(item)}><span className="nav-number">{String(index + 1).padStart(2, "0")}</span>{item}</button>)}</nav>
      <div className="sidebar-bottom"><span className="live-dot" />Procesamiento local<span className="sidebar-foot">Los datos no salen del navegador.</span></div>
    </aside>
    <main className="main">
      <header className="topbar"><div><span className="eyebrow">GESTIÓN DE ACTIVOS / ACT010-B</span><h1>{view}</h1></div><div className="top-actions"><span className={`status-pill ${loadedFiles.length === FILES.length ? "complete" : "partial"}`}>{loadedFiles.length}/{FILES.length} fuentes</span><button className="button secondary" onClick={() => fileInput.current?.click()}>Cargar mis CSV</button><button className="button primary" onClick={exportProject}>Guardar proyecto</button><input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={importCsvFiles} /></div></header>
      <section className="workspace">
        {error && <div className="alert error" role="alert">{error}<button onClick={() => setError("")}>Cerrar</button></div>}
        {notice && <div className="alert success" role="status">{notice}<button onClick={() => setNotice("")}>Cerrar</button></div>}
        {view === "Resumen" && <section>
          <div className="intro-row"><div><h2>De la descarga a una decisión trazable</h2><p>Diagnóstico reproducible de confiabilidad, calidad de datos y programación del mantenimiento.</p></div><span className="period-tag">PERÍODO ANALIZADO · 2025</span></div>
          <div className="stats-grid">
            <Stat label="Avisos en cohorte" value={historyAvailable ? integer.format(cohortSummary.alerts.size) : "No disponible"} note="Correctivos no planificados cerrados" />
            <Stat label="Detención registrada" value={historyAvailable ? `${asNum(cohortSummary.downtime)} h` : "No disponible"} note="Cohorte anual · base tratada" />
            <Stat label="Costo directo" value={historyAvailable ? (cohortSummary.cost === null ? "No estimable" : currency.format(cohortSummary.cost)) : "No disponible"} note="Sin sumar margen perdido" />
            <Stat label="Pilotos" value={integer.format(operation.length)} note="Exposición desde parte de operación" />
          </div>
          <div className="content-grid">
            <article className="panel priority-panel"><div className="panel-heading"><div><span className="eyebrow">HALLAZGO DEL CASO</span><h3>Prioridad según exposición y contexto</h3></div><span className="tag">Base CMMS + fallas confirmadas</span></div>
              <p>La cohorte de órdenes cerradas y los eventos confirmados son poblaciones distintas. La criticidad combina frecuencia observada del escenario con severidad; cualquier escalamiento de seguridad/ambiente se mantiene aunque una intervención no esté lista.</p>
              <DataTable headers={["Activo", "Modo del escenario", "Eventos", "Riesgo", "Clase"]} rows={risk.slice().sort((a, b) => (b.risk ?? Number.NEGATIVE_INFINITY) - (a.risk ?? Number.NEGATIVE_INFINITY)).slice(0, 5).map((item) => [item.equipment, item.mode, asNum(item.count, 0), item.risk === null ? "No estimable" : `${item.risk} / 25`, <span className={`risk ${item.className.toLowerCase()}`} key={item.equipment}>{item.className}</span>])} />
            </article>
            <article className="panel"><div className="panel-heading"><div><span className="eyebrow">ESTADO DE FUENTES</span><h3>Archivos del caso</h3></div><button className="link-button" onClick={() => setView("Datos")}>Ver auditoría →</button></div>
              <div className="source-list">{FILES.map((file) => <div className="source-row" key={file}><span className={`source-check ${sources[file] ? "checked" : ""}`}>{sources[file] ? "✓" : "!"}</span><span>{fileTitle(file)}<small>{file}</small></span><b>{sources[file]?.length ?? "Falta"}</b></div>)}</div>
              <button className="button secondary full-width" onClick={() => fileInput.current?.click()}>Importar o reemplazar CSV</button>
            </article>
          </div>
          <div className="panel banner-panel"><div><span className="eyebrow">PRÓXIMA REVISIÓN</span><h3>La recomendación debe sostenerse con evidencia</h3><p>Revise el modo que cambia de prioridad entre avisos, horas y costo; valide el escenario de riesgo y documente la incertidumbre antes de fijar la tarea RCM.</p></div><button className="button primary" onClick={() => setView("Malos actores")}>Explorar malos actores</button></div>
        </section>}

        {view === "Datos" && <section>
          <div className="intro-row"><div><h2>Importación y calidad del historial</h2><p>Los originales se conservan; las reglas de limpieza se aplican en memoria y cada hallazgo muestra archivo y fila.</p></div><button className="button secondary" onClick={reload}>Restaurar caso de ejemplo</button></div>
          <div className="stats-grid four">
            <Stat label="Filas recibidas" value={integer.format(quality.received)} note="Incluye lote si está activado" />
            <Stat label="Duplicados exactos" value={integer.format(quality.duplicates.length)} note="Se conserva primera ocurrencia" tone={quality.duplicates.length ? "warning" : ""} />
            <Stat label="Exclusiones cronológicas" value={integer.format(quality.chronologyExcluded.length)} note="Fin anterior al inicio" tone={quality.chronologyExcluded.length ? "warning" : ""} />
            <Stat label="Filas tratadas" value={integer.format(quality.treated.length)} note="Sin duplicados ni cronología invertida" />
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">LIMPIEZA TRANSPARENTE</span><h3>Registro de calidad</h3></div><span className="muted">{quality.observations.length} observaciones · {quality.repeatedOrders.length} OT con datos distintos</span></div>
            <div className="quality-counts"><span>Sin aviso: se excluye de cohorte</span><span>Fecha vacía: no equivale a cero</span><span>Detención &gt; duración: se conserva y marca</span><span>Apóstrofe inicial: se normaliza al leer</span></div>
            {quality.conflictingAlerts.length > 0 && <div className="alert error">Avisos con modos incompatibles: {quality.conflictingAlerts.join(", ")}. No asigne esos avisos silenciosamente a una sola falla.</div>}
            {quality.repeatedOrders.length > 0 && <div className="alert warning">OT con registros diferentes para revisar: {quality.repeatedOrders.slice(0, 8).join(", ")}.</div>}
            <DataTable headers={["Tipo", "Archivo / fila", "OT / aviso", "Observación"]} rows={[
              ...quality.duplicates.map((row) => ["Duplicado exacto", `${row.file} · ${row.line}`, `${row.values.OT || "—"} / ${row.values.Aviso || "—"}`, "Se excluye el duplicado; la fila original se mantiene trazable."]),
              ...quality.chronologyExcluded.map((row) => ["Excluida", `${row.file} · ${row.line}`, `${row.values.OT || "—"} / ${row.values.Aviso || "—"}`, "Fecha_fin anterior a Fecha_inicio."]),
              ...quality.observations.map(({ row, reason }) => ["Observación", `${row.file} · ${row.line}`, `${row.values.OT || "—"} / ${row.values.Aviso || "—"}`, reason]),
            ].slice(0, 100)} empty="No se detectaron observaciones con las reglas aplicadas." />
            {(quality.duplicates.length + quality.chronologyExcluded.length + quality.observations.length) > 100 && <p className="muted">Mostrando las primeras 100 incidencias. La exportación incluye el detalle completo.</p>}
            <button className="button secondary" onClick={() => download("auditoria_calidad.csv", Papa.unparse([
              ...quality.duplicates.map((row) => ({ tipo: "Duplicado exacto", archivo: row.file, fila: row.line, motivo: "Se excluye copia exacta", ...row.values })),
              ...quality.chronologyExcluded.map((row) => ({ tipo: "Exclusión cronológica", archivo: row.file, fila: row.line, motivo: "Fin anterior al inicio", ...row.values })),
              ...quality.observations.map(({ row, reason }) => ({ tipo: "Observación", archivo: row.file, fila: row.line, motivo: reason, ...row.values })),
            ]), "text/csv;charset=utf-8")}>Descargar auditoría CSV</button>
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">ARCHIVOS IMPORTADOS</span><h3>Inventario de fuentes</h3></div></div><DataTable headers={["Archivo", "Filas", "Uso"]} rows={FILES.map((file) => [file, sources[file]?.length ?? "Falta", fileTitle(file)])} /></div>
        </section>}

        {view === "Indicadores" && <section>
          <div className="intro-row"><div><h2>Indicadores y exposición</h2><p>Período 2025 · los pilotos usan fallas confirmadas y horas del parte de operación, no avisos cerrados del historial.</p></div><span className="period-tag">50 eventos confirmados · 72 meses-equipo</span></div>
          <div className="panel filter-panel"><span className="eyebrow">FILTRO DE LA COHORTE CMMS · 2025</span><div className="filters">
            {(["area", "family", "equipment"] as const).map((key) => <label key={key}>{key === "area" ? "Área" : key === "family" ? "Familia" : "Equipo"}<select value={filters[key]} onChange={(event) => setFilters((current) => ({ ...current, [key]: event.target.value }))}><option value="">Todas</option>{filterOptions[key].map((value) => <option key={value}>{value}</option>)}</select></label>)}
            <button className="link-button" onClick={() => setFilters(emptyFilters)}>Limpiar filtros</button><span className="muted">{analysis.cohort.length} avisos elegibles · alcance CMMS</span>
          </div></div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">CONFIABILIDAD Y DISPONIBILIDAD</span><h3>Indicadores por activo piloto</h3></div></div>
            <DataTable headers={["Equipo", "Eventos N", "Horas de marcha", "Fallas / 1.000 h", "MTBF (h)", "Disponibilidad", "Fórmula / fuente"]} rows={operation.map((item) => [
              item.equipment, asNum(item.failures, 0), asNum(item.running), asNum(item.failureRate, 3), asNum(item.mtbf), item.availability === null ? "No estimable" : `${decimal.format(item.availability * 100)}%`,
              <span className="formula" key={item.equipment}>1.000 N / Tmarcha · Tmarcha / N · (Trequerido − Tindisp) / Trequerido</span>,
            ])} empty="Faltan el maestro, el parte o las fallas confirmadas." />
            <p className="footnote">Si N = 0, la tasa de fallas es 0 con exposición positiva y MTBF no es estimable. Si falta fuente o denominador, no se inventa disponibilidad.</p>
          </div>
          <div className="content-grid">
            <article className="panel"><div className="panel-heading"><div><span className="eyebrow">COHORTE CMMS · FILTROS ACTIVOS</span><h3>Correctivos no planificados cerrados</h3></div></div>
              <div className="metric-list"><div><span>Avisos únicos</span><strong>{historyAvailable ? integer.format(scopedAlerts) : "No disponible"}</strong></div><div><span>Detención registrada</span><strong>{historyAvailable ? `${asNum(scopedDowntime)} h` : "No disponible"}</strong></div><div><span>Detención media / aviso</span><strong>{historyAvailable && scopedAlerts ? `${asNum(scopedDowntime === null ? null : scopedDowntime / scopedAlerts)} h` : "No estimable"}</strong></div><div><span>Costo directo / aviso</span><strong>{historyAvailable && scopedAlerts && scopedCost !== null ? currency.format(scopedCost / scopedAlerts) : "No estimable"}</strong></div></div>
              <p className="footnote">Filtro: creación 2025 · correctivo · no planificado · aviso informado · estado cerrado · fin válido anterior a 01-01-2026.</p>
            </article>
            <article className="panel"><div className="panel-heading"><div><span className="eyebrow">TRABAJO PENDIENTE</span><h3>Backlog por especialidad</h3></div></div>
              <DataTable headers={["Especialidad", "HH totales", "HH listas", "Capacidad semanal", "Listo (semanas)"]} rows={backlogData.bySpecialty.map((item) => [item.specialty, asNum(item.total), asNum(item.ready), asNum(item.weeklyCapacity), asNum(item.readyWeeks)])} />
            </article>
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">MEZCLA DE MANTENIMIENTO · TODAS LAS ÁREAS</span><h3>OT creadas y cerradas en 2025</h3></div><span className="tag">Costo correctivo = {maintenanceTypes.find((row) => row.type === "Correctivo")?.costShare === null ? "No estimable" : `${decimal.format((maintenanceTypes.find((row) => row.type === "Correctivo")?.costShare ?? 0) * 100)}% del costo registrado`}</span></div>
            <DataTable headers={["Tipo", "OT únicas", "Detención (h)", "HH mano de obra", "Costo (CLP)", "% del costo"]} rows={maintenanceTypes.map((row) => [row.type, integer.format(row.orders), asNum(row.downtime), asNum(row.laborHours), row.cost === null ? "No estimable" : currency.format(row.cost), row.costShare === null ? "No estimable" : `${decimal.format(row.costShare * 100)}%`])} />
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">TENDENCIA DE LA COHORTE</span><h3>Avisos y detención por mes de creación de OT</h3></div><span className="tag">Mes de creación, no de ocurrencia</span></div>
            <div className="chart-legend"><span><i className="legend-bar" />Avisos únicos</span><span><i className="legend-line" />Detención (h)</span></div>
            <MonthlyChart data={monthlyTrend} />
            <DataTable headers={["Mes creación", "Avisos únicos", "Detención (h)"]} rows={monthlyTrend.map((row) => [row.month, integer.format(row.alerts), asNum(row.downtime)])} />
            <p className="footnote">Una variación mensual puede reflejar cambios de exposición, codificación o cierre de avisos; contraste con horas operadas y fecha real de ocurrencia.</p>
          </div>
        </section>}

        {view === "Malos actores" && <section>
          <div className="intro-row"><div><h2>Pareto y Jack Knife</h2><p>Misma cohorte filtrada en todos los gráficos. Los filtros se aplican al historial, no modifican las fichas RCM.</p></div><button className="button secondary" onClick={exportCohort}>Exportar registros filtrados</button></div>
          {quality.conflictingAlerts.length > 0 && <div className="alert warning">Avisos con modos incompatibles excluidos de la atribución por modo: {quality.conflictingAlerts.join(", ")}. Se mantienen en la cohorte general para su revisión.</div>}
          <div className="panel filter-panel"><span className="eyebrow">ALCANCE DEL ANÁLISIS</span><div className="filters">
            {(["area", "family", "equipment"] as const).map((key) => <label key={key}>{key === "area" ? "Área" : key === "family" ? "Familia" : "Equipo"}<select value={filters[key]} onChange={(event) => setFilters((current) => ({ ...current, [key]: event.target.value }))}><option value="">Todas</option>{filterOptions[key].map((value) => <option key={value}>{value}</option>)}</select></label>)}
            <button className="link-button" onClick={() => setFilters(emptyFilters)}>Limpiar filtros</button><span className="muted">{analysis.cohort.length} registros · {analysis.modeRows.length} modos</span>
          </div></div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">ORDEN INDEPENDIENTE POR CRITERIO</span><h3>Pareto por modo de falla</h3></div><select className="criterion" value={paretoCriterion} onChange={(event) => setParetoCriterion(event.target.value as "alerts" | "downtime" | "cost")}><option value="alerts">Avisos únicos</option><option value="downtime">Detención (h)</option><option value="cost">Costo directo (CLP)</option></select></div>
            <div className="chart-legend"><span><i className="legend-bar" />{paretoCriterion === "alerts" ? "Avisos" : paretoCriterion === "downtime" ? "Horas" : "CLP"}</span><span><i className="legend-line" />Acumulado (población completa)</span></div>
            <ParetoChart data={analysis.modeRows} criterion={paretoCriterion} />
            <DataTable headers={["Modo", "Avisos", "Detención (h)", "Costo (CLP)", "Acumulado", "Equipos"]} rows={sortedPareto(analysis.modeRows, paretoCriterion).map((row) => [row.mode, integer.format(row.alerts), asNum(row.downtime), row.cost === null ? "No estimable" : currency.format(row.cost), row.cumulative === null ? "No estimable" : `${decimal.format(row.cumulative * 100)}%`, row.equipment.join(", ")])} />
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">FRECUENCIA VS DETENCIÓN MEDIA</span><h3>Jack Knife · ejes logarítmicos</h3></div></div>
            <p className="footnote">Cortes calculados en el mismo alcance: N/Q = {asNum(analysis.jack.cuts.frequency)} avisos/modo · D/N = {asNum(analysis.jack.cuts.downtime)} h/aviso. La igualdad pertenece al grupo alto.</p>
            <JackKnifeChart data={analysis.jack} />
            <div className="legend-quadrants">{["Agudo y crónico", "Crónico", "Agudo", "Bajo ambos cortes"].map((item) => <span key={item}><i className={`legend-dot ${item === "Agudo y crónico" ? "red" : item === "Crónico" ? "amber" : item === "Agudo" ? "blue" : ""}`} />{item}</span>)}</div>
            {analysis.jack.notRepresentable.length > 0 && <p className="footnote">No representables en escala log: {analysis.jack.notRepresentable.map((row) => row.mode).join(", ")}</p>}
            <DataTable headers={["Modo", "Avisos Nᵢ", "Detención media Dᵢ/Nᵢ (h)", "Cuadrante", "OT / activos"]} rows={analysis.jack.points.map((row) => [row.mode, integer.format(row.alerts), asNum(row.meanDowntime), row.quadrant, row.equipment.join(", ")])} />
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">CONTRASTE DE FAMILIA</span><h3>Bombas centrífugas</h3></div></div><DataTable headers={["Modo", "Avisos", "Detención (h)", "Costo (CLP)", "Equipos"]} rows={sortedPareto(pareto(filteredCohort(quality.treated.filter((row) => normalize(row.values.Tipo_equipo) === "Bomba centrífuga"), emptyFilters)), "alerts").map((row) => [row.mode, integer.format(row.alerts), asNum(row.downtime), row.cost === null ? "No estimable" : currency.format(row.cost), row.equipment.join(", ")])} /></div>
        </section>}

        {view === "Criticidad y RCM" && <section>
          <div className="intro-row"><div><h2>Criticidad, FMECA y decisión RCM II</h2><p>La matriz se calcula desde las fuentes. M-01/M-02 parten de la referencia Excel y se mantienen como decisiones de equipo sujetas a validación técnica.</p></div><span className="tag">Fichas editables · guardado local</span></div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">MATRIZ DE CRITICIDAD</span><h3>Escenarios del maestro</h3></div></div><p className="footnote">Frecuencia: 0→1, 1→2, 2→3, 3–4→4, ≥5→5. Riesgo = frecuencia × máximo de severidad. Seguridad o ambiente = 5 requiere escalamiento.</p>
            <DataTable headers={["Equipo / modo", "A/B/C original", "Eventos confirmados", "Nivel frecuencia", "Seg. / Amb. / Prod.", "Riesgo", "Clase", "Escalamiento"]} rows={risk.map((item) => {
              const asset = assets.find((row) => normalize(row.values.Equipo) === item.equipment)?.values;
              const severities = ["Seguridad_1_a_5", "Ambiente_1_a_5", "Producción_1_a_5"].map((key) => numberValue(asset?.[key]));
              return [`${item.equipment} · ${item.mode}`, item.originalClass, asNum(item.count, 0), asNum(item.frequencyLevel, 0), severities.map((value) => asNum(value, 0)).join(" / "), item.risk === null ? "No estimable" : `${item.risk}/25`, <span className={`risk ${item.className.toLowerCase()}`} key={item.equipment}>{item.className}</span>, item.escalation === null ? "No estimable" : item.escalation ? "Sí · revisión técnica" : "No"];
            })} />
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">DECISIONES DEL EQUIPO</span><h3>Dos modos · FMECA → RCM → acción</h3></div><button className="button secondary" onClick={() => setDecisions(defaultDecisions)}>Restaurar referencia del Excel</button></div>
            <label className="inline-label">Activo del análisis<select className="asset-select" value={selectedEquipment} onChange={(event) => setSelectedEquipment(event.target.value)}>{assets.map((asset) => <option key={asset.values.Equipo} value={normalize(asset.values.Equipo)}>{normalize(asset.values.Equipo)} · {normalize(asset.values.Área)}</option>)}</select></label>
            <div className="decision-grid">{decisions.map((decision, index) => <article className="decision-card" key={decision.id}><div className="panel-heading"><div><span className="eyebrow">{decision.id}</span><h3>{decision.mode || "Modo de falla por definir"}</h3></div><span className="tag">Borrador editable</span></div>
              <div className="form-grid">              {([
                ["functionStandard", "Función y estándar"], ["mode", "Modo de falla"], ["functionalFailure", "Falla funcional"], ["effect", "Efecto local"], ["consequence", "Consecuencia operacional / HSE"], ["controls", "Controles actuales"], ["source", "Fuente y evidencia"], ["rcmQuestions", "Ruta RCM II · preguntas / respuestas"], ["output", "Salida / política RCM"], ["action", "Tarea o acción propuesta"], ["interval", "Intervalo o disparador (fundamento)"], ["validation", "Incertidumbre y validación pendiente"],
              ] as [keyof Decision, string][]).map(([key, label]) => <label key={key}>{label}<textarea rows={key === "mode" ? 1 : 2} value={decision[key]} onChange={(event) => updateDecision(index, key, event.target.value)} placeholder="Registrar dato de fuente, juicio del equipo o supuesto por validar." /></label>)}</div>
              <div className="decision-foot"><span>Equipo: {selectedEquipment || "Sin selección"} · Estado: {decision.output ? "Pendiente de validación técnica" : "Incompleto"}</span><span>Intervalo no inferido automáticamente.</span></div>
            </article>)}</div>
          </div>
        </section>}

        {view === "Planificación" && <section>
          <div className="intro-row"><div><h2>Backlog y programa semanal</h2><p>Semana simulada 05–09 enero 2026 · selección editable; no representa trabajos ejecutados.</p></div><span className="status-pill warning">Programa propuesto · no ejecutado</span></div>
          <div className="stats-grid three">{backlogData.bySpecialty.map((item) => <Stat key={item.specialty} label={item.specialty} value={`${asNum(item.ready)} HH listas`} note={`${asNum(item.readyWeeks)} semanas de capacidad · ${item.readyOrders}/${item.orders} OT listas`} />)}</div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">CARTERA DE 10 ÓRDENES</span><h3>Seleccionar y comprobar factibilidad</h3></div><span className="tag">{selectedOrders.length} seleccionadas</span></div>
            <p className="footnote">Una OT lista requiere materiales, permisos y alcance preparados. Para el programa se validan turno, duración continua, fecha límite, capacidad diaria y técnicos simultáneos.</p>
            <DataTable headers={["Programar", "OT / activo", "Especialidad", "Fecha / ventana", "HH OT / pendientes", "Preparación", "Estado"]} rows={workOrders.map((row) => {
              const id = normalize(row.values.OT_simulada);
              const selected = selectedOrders.includes(id);
              const result = schedule.find((item) => item.id === id);
              const ready = ["Materiales_listos", "Permisos_listos", "Alcance_listo"].every((key) => normalize(row.values[key]).toLowerCase() === "sí");
              const issues = result?.issues ?? [];
              const technicians = numberValue(row.values.Tecnicos_simultaneos);
              const duration = numberValue(row.values.Duracion_h);
              const orderHours = technicians !== null && duration !== null ? technicians * duration : null;
              return [
                <input aria-label={`Programar ${id}`} type="checkbox" checked={selected} onChange={(event) => setSelectedOrders((current) => event.target.checked ? [...current, id] : current.filter((value) => value !== id))} />,
                `${id} · ${normalize(row.values.Equipo)}`, normalize(row.values.Especialidad), `${normalize(row.values.Fecha_ventana)} ${normalize(row.values.Desde)}–${normalize(row.values.Hasta)}`,
                `${asNum(orderHours)} / ${asNum(numberValue(row.values.HH_pendientes))}`,
                ready ? "Lista" : "No lista",
                selected ? issues.length ? `Conflicto: ${issues.join(" ")}` : "Factible con los controles disponibles" : ready ? "Lista para evaluación" : "Retener y levantar restricción",
              ];
            })} />
            <div className="quality-counts"><span>HH totales backlog: {asNum(backlogData.total)}</span><span>HH listas: {asNum(backlogData.ready)}</span><span>Capacidad semanal: {asNum(capacityTotal)} HH</span><span>Advertencia: revisar HH OT vs HH pendientes</span></div>
          </div>
          {schedule.length > 0 && <div className="panel"><div className="panel-heading"><div><span className="eyebrow">VERIFICACIÓN DE CONFLICTOS</span><h3>Resultado de las órdenes seleccionadas</h3></div></div>
            <DataTable headers={["OT", "Fecha", "Especialidad", "HH programadas", "Resultado / conflictos"]} rows={schedule.map((row) => [row.id, row.date, row.specialty, asNum(row.hours), row.issues.length ? row.issues.join(" ") : "Sin conflicto detectado."])} />
          </div>}
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">DETALLE PARA LA ORDEN DE TRABAJO</span><h3>Alcance, recursos y aceptación</h3></div></div><p>La cartera aporta alcances preliminares, especialidad, HH, materiales, permisos y plazos. Vincule la OT a un ID FMECA/RCM antes de emitirla; las condiciones de aceptación y responsables requieren validación del equipo.</p><DataTable headers={["OT", "Alcance preliminar", "Competencia", "Materiales", "Permisos", "Plazo"]} rows={workOrders.map((row) => [normalize(row.values.OT_simulada), normalize(row.values.Alcance_preliminar), normalize(row.values.Especialidad), normalize(row.values.Materiales_listos), normalize(row.values.Permisos_listos), normalize(row.values.Fecha_limite)])} /></div>
        </section>}

        {view === "Economía" && <EconomyView sources={sources} equipment={selectedEquipment} overrides={assumptionOverrides} setOverrides={setAssumptionOverrides} />}

        {view === "Validación" && <section>
          <div className="intro-row"><div><h2>Concordancia y lote de prueba</h2><p>Las cifras de referencia provienen de la guía entregada. Los cálculos de la aplicación se recalculan con las fuentes activas.</p></div><button className={`button ${lotIncluded ? "secondary" : "primary"}`} onClick={() => setLotIncluded((value) => !value)}>{lotIncluded ? "Quitar lote de prueba" : "Aplicar lote 07"}</button></div>
          <div className={`alert ${lotIncluded ? "warning" : "success"}`}>{lotIncluded ? "Vista base + lote: el CSV 07 se agrega a una copia lógica de la historia; las fuentes de operación, fallas y cartera no cambian." : "Vista base: el lote está cargado como fuente independiente y aún no afecta el historial."}</div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">CONTROLES DEL EXCEL / GUÍA</span><h3>Base y base + lote</h3></div><span className="tag">Conteos: tolerancia 0 · horas: ±0,000001 · CLP: ±1</span></div>
            <DataTable headers={["Prueba", "Unidad", "Excel base", "Plataforma base", "Excel + lote", "Plataforma + lote", "Concordancia"]} rows={validationRows(sources, decisions)} />
          </div>
          <div className="content-grid">
            <article className="panel"><div className="panel-heading"><div><span className="eyebrow">EFECTOS DEL LOTE</span><h3>Población y prueba idempotente</h3></div></div><ul className="check-list"><li>Correctivo cerrado del equipo fuera de pilotos: agrega 1 aviso, 6 h y $1.200.000 a la cohorte.</li><li>Preventiva: fuera de la cohorte de correctivos.</li><li>Aviso abierto: se agrega a pendientes, no a cerrados.</li><li>Duplicado exacto: se conserva una sola copia.</li><li>El lote no actualiza fallas confirmadas, exposición, backlog ni la cartera.</li><li>Al volver a aplicar el lote no se acumula otra vez: se agrega desde la fuente original una sola vez.</li></ul></article>
            <article className="panel"><div className="panel-heading"><div><span className="eyebrow">FUENTES FALTANTES</span><h3>Disponibilidad de funciones</h3></div></div><DataTable headers={["Fuente", "Estado", "Funciones que dependen"]} rows={FILES.map((file) => [file, sources[file] ? "Disponible" : "Falta", ({ [FILES[0]]: "Calidad, cohorte, Pareto, economía", [FILES[1]]: "Alcance piloto, funciones y criticidad", [FILES[2]]: "Exposición y disponibilidad", [FILES[3]]: "Confiabilidad y criticidad", [FILES[4]]: "Backlog y programa", [FILES[5]]: "Capacidad y factibilidad", [FILES[6]]: "Supuestos económicos", [FILES[7]]: "Prueba de actualización" } as Record<FileName, string>)[file]])} /></article>
          </div>
          <div className="panel"><div className="panel-heading"><div><span className="eyebrow">EVIDENCIA EXPORTABLE</span><h3>Proyecto y resultados</h3></div><span className="tag">Esquema de proyecto v1</span></div><p>Guarde CSV filtrados y la auditoría; exporte el proyecto JSON para recuperar fuentes, decisiones FMECA/RCM y selección de programa en otra sesión.</p><div className="button-row"><button className="button secondary" onClick={exportCohort}>Descargar cohorte filtrada</button><button className="button secondary" onClick={exportProject}>Exportar proyecto JSON</button><button className="button secondary" onClick={() => projectInput.current?.click()}>Importar proyecto JSON</button><input ref={projectInput} type="file" accept=".json,application/json" hidden onChange={importProject} /></div></div>
        </section>}
      </section>
      <footer className="footer"><span>Plataforma docente · Gestión de Activos · 2025</span><span>Procesamiento íntegramente en el navegador</span></footer>
    </main>
  </div>;
}

function validationRows(sources: Sources, decisions: Decision[]) {
  const history = sources[FILES[0]] ?? [];
  const combinedHistory = [...history, ...(sources[FILES[7]] ?? [])];
  const baseQuality = cleanHistory(history);
  const combinedQuality = cleanHistory(combinedHistory);
  const baseCohort = cohortFor(baseQuality.treated);
  const combinedCohort = cohortFor(combinedQuality.treated);
  const baseModes = pareto(baseCohort.closed);
  const combinedModes = pareto(combinedCohort.closed);
  const baseOperations = operationIndicators(sources);
  const combinedOperations = operationIndicators(sources);
  const baseBacklog = backlog(sources);
  const baseJack = jackKnife(baseModes);
  const combinedJack = jackKnife(combinedModes);
  const values: { label: string; unit: string; baseReference: number | string; baseValue: number | string | null; lotReference: number | string; lotValue: number | string | null; tolerance: number }[] = [
    { label: "Filas recibidas", unit: "filas", baseReference: EXPECTED.base.received, baseValue: baseQuality.received, lotReference: EXPECTED.lot.received, lotValue: combinedQuality.received, tolerance: 0 },
    { label: "Duplicados exactos", unit: "filas", baseReference: EXPECTED.base.duplicates, baseValue: baseQuality.duplicates.length, lotReference: EXPECTED.lot.duplicates, lotValue: combinedQuality.duplicates.length, tolerance: 0 },
    { label: "Filas tratadas", unit: "filas", baseReference: EXPECTED.base.treated, baseValue: baseQuality.treated.length, lotReference: EXPECTED.lot.treated, lotValue: combinedQuality.treated.length, tolerance: 0 },
    { label: "Avisos de cohorte", unit: "avisos únicos", baseReference: EXPECTED.base.alerts, baseValue: baseCohort.alerts.size, lotReference: EXPECTED.lot.alerts, lotValue: combinedCohort.alerts.size, tolerance: 0 },
    { label: "Detención de cohorte", unit: "h", baseReference: EXPECTED.base.downtime, baseValue: baseCohort.downtime, lotReference: EXPECTED.lot.downtime, lotValue: combinedCohort.downtime, tolerance: 0.000001 },
    { label: "Costo de cohorte", unit: "CLP", baseReference: EXPECTED.base.cost, baseValue: baseCohort.cost, lotReference: EXPECTED.lot.cost, lotValue: combinedCohort.cost, tolerance: 1 },
    { label: "Modos de cohorte", unit: "modos", baseReference: EXPECTED.base.modes, baseValue: baseModes.length, lotReference: EXPECTED.lot.modes, lotValue: combinedModes.length, tolerance: 0 },
    { label: "Pendientes al corte", unit: "avisos únicos", baseReference: EXPECTED.base.pending, baseValue: baseCohort.pendingAlerts.size, lotReference: EXPECTED.lot.pending, lotValue: combinedCohort.pendingAlerts.size, tolerance: 0 },
    { label: "Tasa de fallas U-600-P-009", unit: "fallas / 1.000 h", baseReference: EXCEL_REFERENCES.failureRate, baseValue: baseOperations.find((row) => row.equipment === "U-600-P-009")?.failureRate ?? null, lotReference: EXCEL_REFERENCES.failureRate, lotValue: combinedOperations.find((row) => row.equipment === "U-600-P-009")?.failureRate ?? null, tolerance: 0.000001 },
    { label: "Disponibilidad U-600-P-009", unit: "fracción", baseReference: EXCEL_REFERENCES.availability, baseValue: baseOperations.find((row) => row.equipment === "U-600-P-009")?.availability ?? null, lotReference: EXCEL_REFERENCES.availability, lotValue: combinedOperations.find((row) => row.equipment === "U-600-P-009")?.availability ?? null, tolerance: 0.000001 },
    ...Object.entries(EXCEL_REFERENCES.readyWeeks).map(([specialty, reference]) => ({
      label: `Backlog listo · ${specialty}`, unit: "semanas", baseReference: reference,
      baseValue: baseBacklog.bySpecialty.find((row) => row.specialty === specialty)?.readyWeeks ?? null,
      lotReference: reference,
      lotValue: baseBacklog.bySpecialty.find((row) => row.specialty === specialty)?.readyWeeks ?? null,
      tolerance: 0.000001,
    })),
    { label: "Corte Jack Knife N/Q", unit: "avisos / modo", baseReference: EXCEL_REFERENCES.jackFrequency, baseValue: baseJack.cuts.frequency, lotReference: EXCEL_REFERENCES.jackFrequencyLot, lotValue: combinedJack.cuts.frequency, tolerance: 0.000001 },
    { label: "Corte Jack Knife D/N", unit: "h / aviso", baseReference: EXCEL_REFERENCES.jackDowntime, baseValue: baseJack.cuts.downtime, lotReference: EXCEL_REFERENCES.jackDowntimeLot, lotValue: combinedJack.cuts.downtime, tolerance: 0.000001 },
    ...EXCEL_REFERENCES.leaders.map((leader, index) => {
      const criterion = (["alerts", "downtime", "cost"] as const)[index];
      return {
        label: `Líder Pareto ${["frecuencia", "detención", "costo"][index]}`,
        unit: "modo",
        baseReference: leader,
        baseValue: sortedPareto(baseModes, criterion)[0]?.mode ?? null,
        lotReference: leader,
        lotValue: sortedPareto(combinedModes, criterion)[0]?.mode ?? null,
        tolerance: 0,
      };
    }),
  ];
  const display = (value: number | string | null, unit: string) => {
    if (value === null) return "No disponible";
    if (typeof value === "string") return value;
    return unit === "CLP" ? integer.format(value) : unit === "h" ? decimal.format(value) : decimal.format(value);
  };
  const check = (reference: number | string, value: number | string | null, tolerance: number) => {
    const matches = typeof reference === "number" && typeof value === "number"
      ? Math.abs(value - reference) <= tolerance
      : typeof value === "string" && value === reference;
    return matches ? <span className="result-pass">Coincide</span> : <span className="result-fail">{value === null ? "Fuente faltante" : "Difiere"}</span>;
  };
  const rows = values.map((item) => [
    item.label, item.unit, display(item.baseReference, item.unit), display(item.baseValue, item.unit),
    display(item.lotReference, item.unit), display(item.lotValue, item.unit),
    <span key={item.label}>{check(item.baseReference, item.baseValue, item.tolerance)}<br />{check(item.lotReference, item.lotValue, item.tolerance)}</span>,
  ]);
  EXCEL_REFERENCES.routes.forEach((reference, index) => {
    const actual = decisions[index]?.rcmQuestions ?? "";
    const matches = actual.includes(reference);
    rows.push([
      `Ruta y decisión RCM ${index === 0 ? "M-01" : "M-02"}`, "texto", reference, actual || "Sin decisión guardada",
      reference, actual || "Sin decisión guardada",
      <span key={reference} className={matches ? "result-pass" : "result-fail"}>{matches ? "Coincide con Excel" : "Revisar decisión"}</span>,
    ]);
  });
  return rows;
}

function EconomyView({ sources, equipment, overrides, setOverrides }: {
  sources: Sources;
  equipment: string;
  overrides: Record<string, Record<string, string>>;
  setOverrides: (value: Record<string, Record<string, string>>) => void;
}) {
  const rows = economics(sources, equipment);
  return <section><div className="intro-row"><div><h2>Economía y seguimiento</h2><p>Estimación anual por equipo + modo. Costo de OT y margen perdido se calculan por separado.</p></div><span className="tag">Supuestos del CSV 06 · editables</span></div>
    {rows.length ? rows.map((row) => {
      const key = `${row.equipment}|${row.mode}`;
      const changes = overrides[key] ?? {};
      const rf = changes.rf === undefined ? row.rf : numberValue(changes.rf);
      const rd = changes.rd === undefined ? row.rd : numberValue(changes.rd);
      const productive = changes.productive === undefined ? row.productive : numberValue(changes.productive);
      const margin = changes.margin === undefined ? row.margin : numberValue(changes.margin);
      const treatmentCost = changes.treatmentCost === undefined ? row.treatmentCost : numberValue(changes.treatmentCost);
      const calculation = economicCalculation({ h0: row.h0, c0: row.c0, rf, rd, productive, margin, treatmentCost });
      const { h1, l0, l1, net } = calculation;
      const set = (field: string, value: string) => setOverrides({ ...overrides, [key]: { ...changes, [field]: value } });
      return <article className="panel economics-card" key={key}><div className="panel-heading"><div><span className="eyebrow">{row.equipment}</span><h3>{row.mode}</h3></div><span className={`benefit ${net !== null && net >= 0 ? "positive" : "negative"}`}>{net === null ? "No estimable" : currency.format(net)}</span></div>
        <p className="footnote">H₀ y C₀ provienen de la cohorte anual cerrada del mismo equipo y modo. Cohorte: {row.records.length} registro(s). El costo directo de OT excluye el margen perdido, que se añade una sola vez.</p>
        <div className="economics-inputs">
          <label>Reducción frecuencia rᶠ<input type="number" min="0" max="1" step="0.01" value={changes.rf ?? row.rf ?? ""} onChange={(event) => set("rf", event.target.value)} /></label>
          <label>Reducción detención rᵈ<input type="number" min="0" max="1" step="0.01" value={changes.rd ?? row.rd ?? ""} onChange={(event) => set("rd", event.target.value)} /></label>
          <label>Fracción productiva s<input type="number" min="0" max="1" step="0.01" value={changes.productive ?? row.productive ?? ""} onChange={(event) => set("productive", event.target.value)} /></label>
          <label>Margen perdido (CLP/h)<input type="number" min="0" step="1000" value={changes.margin ?? row.margin ?? ""} onChange={(event) => set("margin", event.target.value)} /></label>
          <label>Costo tratamiento (CLP/año)<input type="number" min="0" step="1000" value={changes.treatmentCost ?? row.treatmentCost ?? ""} onChange={(event) => set("treatmentCost", event.target.value)} /></label>
          <button className="link-button" onClick={() => { const next = { ...overrides }; delete next[key]; setOverrides(next); }}>Restaurar supuestos</button>
        </div>
        {calculation.error && <div className="alert warning">{calculation.error}</div>}
        <div className="formula-grid"><div><span>H₀ · detención</span><strong>{asNum(row.h0)} h/año</strong></div><div><span>C₀ · costo directo</span><strong>{row.c0 === null ? "No estimable" : `${currency.format(row.c0)}/año`}</strong></div><div><span>H₁ = H₀(1−rᶠ)(1−rᵈ)</span><strong>{asNum(h1)} h/año</strong></div><div><span>L₀ = C₀ + sH₀m</span><strong>{l0 === null ? "No estimable" : currency.format(l0)}</strong></div><div><span>L₁ = C₀(1−rᶠ) + sH₁m</span><strong>{l1 === null ? "No estimable" : currency.format(l1)}</strong></div><div><span>Bneto = L₀ − L₁ − Ctrat</span><strong>{net === null ? "No estimable" : currency.format(net)}</strong></div></div>
        <p className="footnote">s = {asNum(productive)} · m = {margin === null ? "No estimable" : `${currency.format(margin)}/h`} · rᶠ y rᵈ son supuestos, no garantías. Una mejora económica no elimina revisión de seguridad o ambiente.</p>
      </article>;
    }) : <div className="panel empty">Carga el maestro, historial y tratamientos para mostrar el análisis económico.</div>}
    <div className="panel"><div className="panel-heading"><div><span className="eyebrow">SEGUIMIENTO</span><h3>Indicadores propuestos para completar</h3></div></div><DataTable headers={["Tipo", "Indicador", "Fórmula / unidad", "Línea base", "Meta / responsable / plazo"]} rows={[
      ["Efecto", "Tasa de fallas del escenario", "Eventos confirmados / horas de marcha × 1.000 · fallas/1.000 h", "Calcular desde CSV 02/03", "Definir por el equipo · responsable y fecha pendientes"],
      ["Ejecución", "Cumplimiento de tarea RCM", "Tareas ejecutadas a tiempo / tareas programadas · %", "Sin ejecución observada", "Definir por el equipo · responsable y frecuencia pendientes"],
    ]} /></div>
  </section>;
}

export default App;
