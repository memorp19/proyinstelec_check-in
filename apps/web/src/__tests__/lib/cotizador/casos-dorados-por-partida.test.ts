import { describe, it, expect } from "vitest";
import { calcularCotizacion, faltaTipoCambio, importeEnLetra } from "@/src/lib/cotizador";
import type { EntradaCotizacion } from "@/src/lib/cotizador";
import { ENTRADA_280, HIST_MONTOS_280, PDF_280 } from "./casos/280";
import { ENTRADA_249, PDF_249 } from "./casos/249";
import { ENTRADA_078, HIST_MONTOS_078, PDF_078 } from "./casos/078";

/**
 * El modo «Totales por partida» contra cotizaciones reales.
 *
 * Las mismas dos clases que en `casos-dorados.test.ts`: los **casos dorados**
 * están anclados al PDF que recibió el cliente y sus entradas salen de la celda
 * o del renglón que las produjo; los **escenarios** no tienen PDF detrás y
 * fijan una regla.
 *
 * La regla del documento y del monto (Eduardo, 26 nov): sin la marca de
 * alternativas, un bloque **por moneda** y el monto es su total; con la marca,
 * un bloque **por partida** y el monto de cada moneda es el de la partida
 * mayor.
 */

const importes = (r: ReturnType<typeof calcularCotizacion>) =>
  r.partidas.map((p) => [p.id, p.precioUnitario, p.importe]);

// ══════════════════════════════════════════════════════════════════════════════
// CASOS DORADOS
// ══════════════════════════════════════════════════════════════════════════════

describe("CASO DORADO · 280, dos alternativas en pesos (anclada a su PDF)", () => {
  const r = calcularCotizacion(ENTRADA_280);

  it("cada alternativa da el precio del PDF", () => {
    expect(importes(r)).toEqual(PDF_280.partidas);
  });

  it("el gasto general se reparte entre las dos, como lo hizo el cotizador viejo", () => {
    expect(r.partidas.map((p) => p.gastoAsignado)).toEqual([15000, 15000]);
  });

  it("el ajuste de 0.20 es el de Cot_Partidas, y solo lo lleva la segunda", () => {
    expect(r.partidas.map((p) => p.ajuste)).toEqual([0, 0.2]);
  });

  it("sale un bloque por alternativa, con el subtotal, IVA y total del PDF", () => {
    expect(r.bloques).toEqual([
      { moneda: "MXN", partidas: ["P1"], subtotal: 953400, iva: 152544, total: 1105944 },
      { moneda: "MXN", partidas: ["P2"], subtotal: 691053, iva: 110568.48, total: 801621.48 },
    ]);
  });

  it("la letra de cada bloque es la del PDF", () => {
    expect(r.bloques!.map((b) => importeEnLetra(b.total, b.moneda))).toEqual(
      PDF_280.bloques.map((b) => b.letra),
    );
  });

  it("el monto es el de la alternativa mayor, no la suma que guardó el ERP viejo", () => {
    expect(r.montos).toEqual({ MXN: 1105944, USD: null });
    expect(r.montos!.MXN).not.toBe(HIST_MONTOS_280.total);
  });

  it("sin la marca, las dos alternativas caerían en un solo bloque: la cifra que se descarta", () => {
    const sinMarca = calcularCotizacion({ ...ENTRADA_280, alternativas: false });
    expect(sinMarca.bloques).toHaveLength(1);
    expect(sinMarca.bloques![0]).toMatchObject({
      subtotal: HIST_MONTOS_280.subtotal,
      iva: HIST_MONTOS_280.iva,
      total: HIST_MONTOS_280.total,
    });
  });

  it("los totales sueltos describen la alternativa mayor", () => {
    expect([r.moneda, r.subtotal, r.iva, r.total]).toEqual(["MXN", 953400, 152544, 1105944]);
  });

  it("no avisa nada: la captura está completa", () => {
    expect(r.avisos).toEqual([]);
  });
});

describe("CASO DORADO · 249, una asesoría distinta en cada partida (anclada a su PDF)", () => {
  const r = calcularCotizacion(ENTRADA_249);
  const [p1, p2] = r.partidas;

  it("cada partida da el precio del PDF", () => {
    expect(importes(r)).toEqual(PDF_249.partidas);
  });

  it("la partida 1 lleva su 5 % y la 2 su 17 %", () => {
    expect(r.partidas.map((p) => p.asesoriaPct)).toEqual([5, 17]);
    // 874,714.11 × 5 % y 217,800 × 17 %.
    expect([p1.asesoria, p2.asesoria]).toEqual([43735.71, 37026]);
  });

  it("los viáticos son de la partida 1 y llevan su utilidad, como en X8", () => {
    expect(p1.gastoAsignado).toBe(76272);
    expect(p2.gastoAsignado).toBe(0);
    expect(p1.costoTotal).toBe(874714.11);
  });

  it("el ROUNDUP de Z8 queda como precio final, con el ajuste derivado a la vista", () => {
    expect(p1.ajuste).toBe(0.18);
    expect(p1.ajusteDerivado).toBe(true);
    expect(p2.ajuste).toBe(0);
  });

  it("sin la marca y toda en pesos, sale UNA tabla: 1,361,000.16", () => {
    expect(r.bloques).toEqual([
      { moneda: "MXN", partidas: ["P1", "P2"], subtotal: 1173276, iva: 187724.16, total: 1361000.16 },
    ]);
  });

  it("su total es el de las dos tablas del PDF hecho a mano juntas", () => {
    const [a, b] = PDF_249.totales;
    expect(r.bloques![0].total).toBe(Math.round((a + b) * 100) / 100);
  });

  it("el monto es la suma, en pesos", () => {
    expect(r.montos).toEqual({ MXN: 1361000.16, USD: null });
  });

  it("la letra del total", () => {
    expect(importeEnLetra(r.bloques![0].total, "MXN")).toBe(
      "UN MILLÓN TRESCIENTOS SESENTA Y UN MIL PESOS 16/100 M.N.",
    );
  });
});

describe("CASO DORADO · 078, dólares y pesos (anclada a su PDF)", () => {
  const r = calcularCotizacion(ENTRADA_078);

  it("las cinco partidas dan los importes del PDF, cada una en su moneda", () => {
    expect(importes(r)).toEqual(PDF_078.partidas);
    expect(r.partidas.map((p) => p.moneda)).toEqual(["USD", "USD", "MXN", "MXN", "MXN"]);
  });

  it("los servicios cotizados en dólares cierran en pesos con el tipo de la versión", () => {
    // 40,000 × 1.2 × 20 y 8,000 × 1.2 × 20 (Z18 y Z19).
    expect(r.partidas.find((p) => p.id === "P3")!.costoTotal).toBe(960000);
    expect(r.partidas.find((p) => p.id === "P4")!.costoTotal).toBe(192000);
  });

  it("la partida 1 lleva su 0 % escrito; las demás heredan el 10 %", () => {
    expect(r.partidas.map((p) => p.asesoriaPct)).toEqual([0, 10, 10, 10, 10]);
    expect(r.partidas[0].asesoria).toBe(0);
  });

  it("sale un bloque por moneda, en el orden del PDF, con sus totales", () => {
    expect(r.bloques).toEqual(
      PDF_078.bloques.map((b) => ({
        moneda: b.moneda, partidas: b.partidas, subtotal: b.subtotal, iva: b.iva, total: b.total,
      })),
    );
  });

  it("el IVA de cada bloque va sobre su subtotal", () => {
    // 243,229.40 × 16 % = 38,916.704 → 38,916.70.
    expect(r.bloques![0].iva).toBe(38916.7);
  });

  it("lo que cuesta cada moneda antes del 10 % es AD8 y AD35 del Excel", () => {
    const costo = (ids: string[]) =>
      Math.round(r.partidas.filter((p) => ids.includes(p.id)).reduce((s, p) => s + p.costoTotal, 0) * 100) / 100;
    expect(costo(["P1", "P2"])).toBe(PDF_078.costoAntesDeAsesoria.USD);
    expect(costo(["P3", "P4", "P5"])).toBe(PDF_078.costoAntesDeAsesoria.MXN);
  });

  it("el monto lleva las dos monedas: el ERP viejo perdió los pesos", () => {
    expect(r.montos).toEqual({ USD: 282146.1, MXN: 3950496 });
    expect(HIST_MONTOS_078.MXN).toBeNull();
  });

  it("los totales sueltos son los de la moneda de la cotización, sin dólares dentro", () => {
    expect([r.moneda, r.subtotal, r.iva, r.total]).toEqual(["MXN", 3405600, 544896, 3950496]);
    expect(r.costoTotal).toBe(PDF_078.costoAntesDeAsesoria.MXN);
  });

  it("la letra del bloque en pesos es la del PDF", () => {
    expect(importeEnLetra(r.bloques![1].total, "MXN")).toBe(PDF_078.bloques[1].letra);
  });

  it("la letra del bloque en dólares lleva las cifras del PDF", () => {
    // «AMERICANOS» entra con el PR del documento (decisión del 26 nov).
    expect(importeEnLetra(r.bloques![0].total, "USD")).toBe(
      PDF_078.bloques[0].letra.replace(" AMERICANOS", ""),
    );
  });

  it("con su tipo de cambio, se puede mandar a revisión", () => {
    expect(faltaTipoCambio(ENTRADA_078)).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// ESCENARIO — gastos en una moneda repartidos a partidas de otra
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Ningún caso real lo tiene: la 280 y la 249 llevan los gastos en la misma
 * moneda que sus partidas, y la 078 no tiene gastos. Las cifras salen de las
 * reglas del ERP viejo (`COT_03:638-719`): repartir en la moneda de los gastos,
 * pesando cada partida en esa moneda, y convertir después.
 */
const escenario = (extra: Partial<EntradaCotizacion> = {}): EntradaCotizacion => ({
  modo: "POR_PARTIDA",
  moneda: "MXN",
  monedaGastos: "MXN",
  reparto: "PROPORCIONAL",
  tipoCambio: { valor: 18.5, origen: "BANXICO" },
  partidas: [
    { id: "EQ", orden: 1, titulo: "Equipo importado", cantidad: 1, moneda: "USD", conceptos: [{ codigo: "E", cantidad: 1, costo: 1000 }] },
    { id: "IN", orden: 2, titulo: "Instalación", cantidad: 1, moneda: "MXN", conceptos: [{ codigo: "I", cantidad: 1, costo: 5000 }] },
  ],
  gastos: [{ codigo: "G", cantidad: 1, costo: 6000 }],
  ...extra,
});
const gastoDe = (r: ReturnType<typeof calcularCotizacion>, id: string) =>
  r.partidas.find((p) => p.id === id)!.gastoAsignado;

describe("ESCENARIO · gastos en pesos para una partida en dólares", () => {
  it("proporcional: cada partida pesa en pesos, y lo de la de dólares se convierte después", () => {
    const r = calcularCotizacion(escenario());
    // Pesos de 18,500 y 5,000 → 4,723.40 y 1,276.60 MXN; 4,723.40 / 18.50.
    expect(gastoDe(r, "EQ")).toBe(255.32);
    expect(gastoDe(r, "IN")).toBe(1276.6);
  });

  it("pesar los dólares sin convertir daría 54.05 USD: la cifra que se descarta", () => {
    expect(gastoDe(calcularCotizacion(escenario()), "EQ")).not.toBe(54.05);
  });

  it("igual: 3,000 MXN a cada una, y la de dólares los recibe convertidos", () => {
    const r = calcularCotizacion(escenario({ reparto: "IGUAL" }));
    expect(gastoDe(r, "EQ")).toBe(162.16);
    expect(gastoDe(r, "IN")).toBe(3000);
  });

  it("a mano: lo capturado va en pesos y se convierte", () => {
    const base = escenario({ reparto: "MANUAL" });
    const r = calcularCotizacion({
      ...base,
      partidas: [
        { ...base.partidas[0], gastoManual: 1850 },
        { ...base.partidas[1], gastoManual: 4150 },
      ],
    });
    expect(gastoDe(r, "EQ")).toBe(100);
    expect(gastoDe(r, "IN")).toBe(4150);
  });

  it("sin tipo de cambio, la de dólares sale del reparto y no se pierde el gasto", () => {
    const r = calcularCotizacion(escenario({ reparto: "IGUAL", tipoCambio: undefined }));
    expect(gastoDe(r, "EQ")).toBe(0);
    expect(gastoDe(r, "IN")).toBe(6000);
    expect(r.avisos).toContain(
      "Los gastos están en MXN y no hay tipo de cambio: la partida 1 no recibe gastos generales. " +
        "Se repartieron entre las de MXN.",
    );
  });

  it("y sin tipo de cambio no se manda a revisión", () => {
    const e = escenario({ tipoCambio: undefined });
    expect(faltaTipoCambio(e)).toBe(true);
    expect(calcularCotizacion(e).avisos).toContain(
      "Hay partidas en USD y no hay tipo de cambio: así no se puede mandar a revisión.",
    );
  });
});
