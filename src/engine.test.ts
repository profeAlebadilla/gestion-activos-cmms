import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  backlog, cleanHistory, cohortFor, criticality, economicCalculation, economics, FILES, jackKnife, maintenanceSummary, operationIndicators,
  parseCsv, parseDate, pareto, sortedPareto, type Sources,
  scheduleOrders,
} from "./engine";

function readCase(): Sources {
  return Object.fromEntries(FILES.map((file) => [
    file,
    parseCsv(readFileSync(new URL(`../public/data/${file}`, import.meta.url), "utf8"), file),
  ])) as Sources;
}

describe("lectura y reglas del caso CMMS", () => {
  it("reconoce fechas de historial, adjuntos y meses sin aceptar fechas imposibles", () => {
    expect(parseDate("01-01-2025 04:00")).toBe(Date.UTC(2025, 0, 1, 4));
    expect(parseDate("2025-01-01")).toBe(Date.UTC(2025, 0, 1));
    expect(parseDate("2025-01")).toBe(Date.UTC(2025, 0, 1));
    expect(parseDate("31-02-2025 08:00")).toBeNull();
    expect(parseDate("")).toBeNull();
  });

  it("concilia filas recibidas, duplicados, cronologías y filas tratadas con la guía", () => {
    const sources = readCase();
    const quality = cleanHistory(sources[FILES[0]] ?? []);
    expect([quality.received, quality.duplicates.length, quality.chronologyExcluded.length, quality.treated.length])
      .toEqual([1587, 0, 106, 1481]);
  });

  it("reproduce los controles de cohorte y lote sin contar dos veces el duplicado", () => {
    const sources = readCase();
    const base = cleanHistory(sources[FILES[0]] ?? []);
    const baseCohort = cohortFor(base.treated);
    expect(baseCohort.alerts.size).toBe(327);
    expect(baseCohort.downtime).toBeCloseTo(2580.5, 7);
    expect(baseCohort.cost).toBe(511950484);
    expect(baseCohort.pendingAlerts.size).toBe(55);
    expect(pareto(baseCohort.closed)).toHaveLength(42);

    const combined = cleanHistory([...(sources[FILES[0]] ?? []), ...(sources[FILES[7]] ?? [])]);
    const lotCohort = cohortFor(combined.treated);
    expect([combined.received, combined.duplicates.length, combined.treated.length]).toEqual([1591, 1, 1484]);
    expect(lotCohort.alerts.size).toBe(328);
    expect(lotCohort.downtime).toBeCloseTo(2586.5, 7);
    expect(lotCohort.cost).toBe(513150484);
    expect(lotCohort.pendingAlerts.size).toBe(56);
    expect(pareto(lotCohort.closed)).toHaveLength(42);
  });

  it("mantiene los indicadores de los seis pilotos independientes del lote", () => {
    const sources = readCase();
    const base = operationIndicators(sources);
    const lot = operationIndicators({ ...sources, [FILES[0]]: [...(sources[FILES[0]] ?? []), ...(sources[FILES[7]] ?? [])] });
    expect(base.map((row) => row.failures)).toEqual([13, 10, 9, 9, 5, 4]);
    expect(lot).toEqual(base);
    expect(base[0].running).toBe(5505.5);
    expect(base[0].availability).toBeCloseTo(0.96909246575, 9);
    const historyQuality = cleanHistory(sources[FILES[0]] ?? []);
    const lotQuality = cleanHistory([...(sources[FILES[0]] ?? []), ...(sources[FILES[7]] ?? [])]);
    const baseJack = jackKnife(pareto(cohortFor(historyQuality.treated).closed));
    const lotJack = jackKnife(pareto(cohortFor(lotQuality.treated).closed));
    expect(lotJack.cuts.frequency).toBeCloseTo(328 / 42, 8);
    expect(lotJack.cuts.downtime).toBeCloseTo(2586.5 / 328, 8);
    expect(lotJack.cuts.frequency).not.toBe(baseJack.cuts.frequency);
  });

  it("reproduce la mezcla de mantenimiento cerrada del Excel", () => {
    const sources = readCase();
    const mix = maintenanceSummary(cleanHistory(sources[FILES[0]] ?? []).treated);
    expect(mix.map(({ type, orders, cost }) => [type, orders, cost])).toEqual([
      ["Correctivo", 327, 511950484],
      ["Predictivo", 147, 24489382],
      ["Preventivo", 470, 279371193],
    ]);
    expect(mix[0].downtime).toBeCloseTo(2580.5, 7);
    expect(mix[0].laborHours).toBeCloseTo(7551.3, 6);
    expect(mix[1].laborHours).toBeCloseTo(557.7, 6);
    expect(mix[2].laborHours).toBeCloseTo(4178, 6);
    expect(mix[0].costShare).toBeCloseTo(0.6275, 3);
  });

  it("calcula cortes Jack Knife, acumulados completos y ordenamientos independientes", () => {
    const sources = readCase();
    const cohort = cohortFor(cleanHistory(sources[FILES[0]] ?? []).treated);
    const rows = pareto(cohort.closed);
    const jack = jackKnife(rows);
    expect(jack.cuts.frequency).toBeCloseTo(327 / 42, 8);
    expect(jack.cuts.downtime).toBeCloseTo(2580.5 / 327, 8);
    expect(sortedPareto(rows, "alerts").at(-1)?.cumulative).toBe(1);
    expect(sortedPareto(rows, "downtime")[0].mode).toBe("Vibración alta");
    expect(sortedPareto(rows, "cost")[0].mode).toBe("Temperatura rodamiento alta");
    expect(new Set(rows.map((row) => row.mode)).size).toBe(42);
  });

  it("reproduce la matriz de criticidad y los backlog por especialidad", () => {
    const sources = readCase();
    expect(criticality(sources).map((row) => [row.count, row.risk, row.className])).toEqual([
      [6, 20, "Crítico"], [2, 12, "Alto"], [3, 16, "Crítico"],
      [5, 15, "Alto"], [2, 12, "Alto"], [2, 15, "Alto"],
    ]);
    expect(backlog(sources).bySpecialty.map((row) => [row.specialty, row.total, row.ready, row.weeklyCapacity])).toEqual([
      ["Mecánica", 44, 26, 60], ["Instrumentación", 11, 7, 30], ["Eléctrica", 7, 7, 30],
    ]);
  });

  it("detecta una competencia real de ventanas sin marcar el programa de referencia", () => {
    const sources = readCase();
    expect(scheduleOrders(sources, ["TF-01"]).every((row) => row.issues.length === 0)).toBe(true);
    const conflict = scheduleOrders(sources, ["TF-01", "TF-02"]);
    expect(conflict).toHaveLength(2);
    expect(conflict.every((row) => row.issues.some((issue) => issue.includes("Concurrencia")))).toBe(true);
    expect(conflict.every((row) => row.issues.some((issue) => issue.includes("Carga diaria")))).toBe(true);
  });

  it("reproduce la evaluación económica docente y maneja el caso sin mejora", () => {
    const sources = readCase();
    const result = economics(sources, "U-600-P-009").find((row) => row.mode === "Cavitación");
    expect(result?.h0).toBeCloseTo(43.1, 8);
    expect(result?.c0).toBe(5629807);
    expect(Math.abs((result?.net ?? Number.NaN) - 2221466)).toBeLessThanOrEqual(1);
  });

  it("no inventa entradas económicas ausentes y valida fracciones y escenario sin mejora", () => {
    const baseline = { h0: 12, c0: 1000, rf: 0, rd: 0, productive: 0.5, margin: 200, treatmentCost: 0 };
    expect(economicCalculation(baseline)).toMatchObject({ h1: 12, net: 0, error: null });
    expect(economicCalculation({ ...baseline, treatmentCost: 20 }).net).toBe(-20);
    expect(economicCalculation({ ...baseline, rf: 1.1 }).error).toContain("entre 0 y 1");
    expect(economicCalculation({ ...baseline, h0: null }).net).toBeNull();
    expect(economicCalculation({ ...baseline, h0: null }).error).toContain("No estimable");
  });

  it("deja no estimable una métrica cuando falta la fuente o el valor requerido", () => {
    const sources = readCase();
    const noOperation = { ...sources, [FILES[2]]: undefined };
    expect(operationIndicators(noOperation)[0].availability).toBeNull();
    expect(criticality({ ...sources, [FILES[3]]: undefined })[0].risk).toBeNull();
    const history = sources[FILES[0]]?.[0];
    expect(history).toBeDefined();
    if (!history) return;
    const missingHours = { ...history, values: { ...history.values, Downtime_h: "" } };
    const result = pareto([missingHours])[0];
    expect(result.downtime).toBeNull();
    expect(result.cost).not.toBeNull();
  });

  it("no atribuye un aviso a dos modos incompatibles", () => {
    const sources = readCase();
    const row = sources[FILES[0]]?.[0];
    expect(row).toBeDefined();
    if (!row) return;
    const first = { ...row, values: { ...row.values, Aviso: "AVISO-AMBIGUO", Modo_falla: "Modo A" } };
    const second = { ...row, values: { ...row.values, Aviso: "AVISO-AMBIGUO", Modo_falla: "Modo B" } };
    expect(pareto([first, second])).toHaveLength(0);
    expect(cleanHistory([first, second]).conflictingAlerts).toContain("AVISO-AMBIGUO");
  });
});
