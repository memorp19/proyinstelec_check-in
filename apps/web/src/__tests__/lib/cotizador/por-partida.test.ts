import { describe, it, expect } from "vitest";
import {
  alternativaMayor,
  AVISO_FALTA_TIPO_CAMBIO,
  calcularCotizacion,
  faltaTipoCambio,
  montosDeBloques,
} from "@/src/lib/cotizador";
import type { EntradaCotizacion, Partida } from "@/src/lib/cotizador";

/**
 * Las reglas del modo «Totales por partida», una por una. Los casos reales
 * —la 280, la 249 y la 078— están en `casos-dorados-por-partida.test.ts`.
 */

/** Una partida de un solo concepto, sin utilidad. */
const partida = (id: string, costo: number, extra: Partial<Partida> = {}): Partida => ({
  id,
  titulo: `Partida ${id}`,
  cantidad: 1,
  conceptos: [{ codigo: id, cantidad: 1, costo }],
  ...extra,
});

const porPartida = (partidas: Partida[], extra: Partial<EntradaCotizacion> = {}): EntradaCotizacion => ({
  modo: "POR_PARTIDA",
  moneda: "MXN",
  tipoCambio: { valor: 20, origen: "BANXICO" },
  partidas,
  ...extra,
});

const de = (r: ReturnType<typeof calcularCotizacion>, id: string) => r.partidas.find((p) => p.id === id)!;

describe("modo general: lo de cada partida se ignora", () => {
  const base: EntradaCotizacion = {
    moneda: "MXN",
    asesoriaPct: 10,
    tipoCambio: { valor: 20, origen: "BANXICO" },
    partidas: [partida("A", 1000), partida("B", 3000)],
  };

  it("la moneda, el % de cada partida y la marca de alternativas no mueven nada", () => {
    const conDatos = calcularCotizacion({
      ...base,
      alternativas: true,
      partidas: [partida("A", 1000, { moneda: "USD", asesoriaPct: 0 }), partida("B", 3000, { asesoriaPct: 50 })],
    });
    const sinDatos = calcularCotizacion(base);
    expect(conDatos.partidas.map((p) => p.total)).toEqual(sinDatos.partidas.map((p) => p.total));
    expect(conDatos.bloques).toEqual(sinDatos.bloques);
    expect(conDatos.alternativas).toBe(false);
    expect(conDatos.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([["MXN", 10], ["MXN", 10]]);
  });

  it("un solo bloque, igual a los totales de siempre, y el monto en su moneda", () => {
    const r = calcularCotizacion(base);
    expect(r.modo).toBe("GENERAL");
    expect(r.bloques).toEqual([
      { moneda: "MXN", partidas: ["A", "B"], subtotal: r.subtotal, iva: r.iva, total: r.total },
    ]);
    expect(r.montos).toEqual({ MXN: r.total, USD: null });
  });

  it("sin partidas también hay un bloque, en ceros", () => {
    const r = calcularCotizacion({ moneda: "USD", partidas: [] });
    expect(r.bloques).toEqual([{ moneda: "USD", partidas: [], subtotal: 0, iva: 0, total: 0 }]);
    expect(r.montos).toEqual({ MXN: null, USD: 0 });
  });

  it("no falta el tipo de cambio si no hay nada que convertir, ni con partidas marcadas en USD", () => {
    const e: EntradaCotizacion = { moneda: "MXN", partidas: [partida("A", 1000, { moneda: "USD" })] };
    expect(faltaTipoCambio(e)).toBe(false);
  });
});

describe("la moneda de cada partida", () => {
  it("sin la suya, hereda la de la cotización", () => {
    const r = calcularCotizacion(porPartida([partida("A", 100), partida("B", 100, { moneda: "USD" })]));
    expect(r.partidas.map((p) => p.moneda)).toEqual(["MXN", "USD"]);
  });

  it("un concepto en dólares dentro de una partida en pesos se multiplica por el tipo de cambio", () => {
    const r = calcularCotizacion(
      porPartida([partida("A", 0, { conceptos: [{ codigo: "X", cantidad: 1, costo: 100, monedaCosto: "USD" }] })]),
    );
    expect(de(r, "A").costoTotal).toBe(2000);
  });

  it("un concepto en pesos dentro de una partida en dólares se divide", () => {
    const r = calcularCotizacion(
      porPartida([
        partida("A", 0, { moneda: "USD", conceptos: [{ codigo: "X", cantidad: 1, costo: 2000, monedaCosto: "MXN" }] }),
      ]),
    );
    expect(de(r, "A").costoTotal).toBe(100);
  });

  it("un concepto en la moneda de su partida no se convierte, aunque la cotización sea de otra", () => {
    const r = calcularCotizacion(
      porPartida([partida("A", 0, { moneda: "USD", conceptos: [{ codigo: "X", cantidad: 1, costo: 50, monedaCosto: "USD" }] })]),
    );
    expect(de(r, "A").costoTotal).toBe(50);
  });
});

describe("la asesoría de cada partida", () => {
  const r = calcularCotizacion(
    porPartida(
      [
        partida("HEREDA", 1000),
        partida("NULA", 1000, { asesoriaPct: null }),
        partida("CERO", 1000, { asesoriaPct: 0 }),
        partida("PROPIA", 1000, { asesoriaPct: 17 }),
      ],
      { asesoriaPct: 10 },
    ),
  );

  it("sin la suya hereda la de la cotización; nunca cae a 0 por omisión", () => {
    expect(de(r, "HEREDA").asesoria).toBe(100);
    expect(de(r, "NULA").asesoria).toBe(100);
  });

  it("un 0 escrito es 0, y un porcentaje propio manda", () => {
    expect(de(r, "CERO").asesoria).toBe(0);
    expect(de(r, "PROPIA").asesoria).toBe(170);
    expect(r.partidas.map((p) => p.asesoriaPct)).toEqual([10, 10, 0, 17]);
  });

  it("es su porcentaje sobre su costo, sin repartir nada entre partidas", () => {
    // En general, el 10 % de 1,000 + 3,000 se repartiría en proporción; aquí
    // cada una lleva el suyo y no depende de las demás.
    const sola = calcularCotizacion(porPartida([partida("A", 1234.56, { asesoriaPct: 7 })]));
    const acompanada = calcularCotizacion(
      porPartida([partida("A", 1234.56, { asesoriaPct: 7 }), partida("B", 99999, { asesoriaPct: 30 })]),
    );
    expect(de(sola, "A").asesoria).toBe(86.42);
    expect(de(acompanada, "A").asesoria).toBe(86.42);
  });

  it("el ajuste queda fuera de su base, como en la 277", () => {
    const r2 = calcularCotizacion(porPartida([partida("A", 1000, { asesoriaPct: 10, ajuste: 0.39 })]));
    expect(de(r2, "A").asesoria).toBe(100);
    expect(de(r2, "A").total).toBe(1100.39);
  });

  it("fuera de 0 a 100 avisa, diciendo de qué partida", () => {
    const r2 = calcularCotizacion(porPartida([partida("A", 1000, { orden: 3, asesoriaPct: 120 })]));
    expect(r2.avisos).toContain("La asesoría de la partida 3 es 120 %, fuera del rango razonable de 0 a 100. Revísala.");
  });

  it("negativa no resta: se queda en 0, como la general", () => {
    const r2 = calcularCotizacion(porPartida([partida("A", 1000, { asesoriaPct: -5 })]));
    expect(de(r2, "A").asesoria).toBe(0);
  });

  it("sobre un costo en negativo tampoco: no hay asesoría que cobrar sobre una pérdida", () => {
    const r2 = calcularCotizacion(porPartida([partida("A", -1000, { asesoriaPct: 10 })]));
    expect(de(r2, "A").asesoria).toBe(0);
  });

  it("si el porcentaje fuera de rango es el heredado, avisa una vez, el general", () => {
    const r2 = calcularCotizacion(porPartida([partida("A", 1000), partida("B", 1000)], { asesoriaPct: 120 }));
    expect(r2.avisos.filter((a) => a.includes("asesoría"))).toEqual([
      "La asesoría es 120 %, fuera del rango razonable de 0 a 100. Revísala.",
    ]);
  });
});

describe("los bloques de totales", () => {
  it("sin la marca, uno por moneda, en el orden en que aparecen", () => {
    const r = calcularCotizacion(
      porPartida([
        partida("U1", 100, { moneda: "USD" }),
        partida("M1", 1000),
        partida("U2", 200, { moneda: "USD" }),
        partida("M2", 3000),
      ]),
    );
    expect(r.bloques!.map((b) => [b.moneda, b.partidas])).toEqual([
      ["USD", ["U1", "U2"]],
      ["MXN", ["M1", "M2"]],
    ]);
  });

  it("todo en una moneda es un solo bloque", () => {
    const r = calcularCotizacion(porPartida([partida("A", 1000), partida("B", 3000)]));
    expect(r.bloques).toEqual([{ moneda: "MXN", partidas: ["A", "B"], subtotal: 4000, iva: 640, total: 4640 }]);
  });

  it("con la marca, uno por partida, aunque compartan moneda", () => {
    const r = calcularCotizacion(porPartida([partida("A", 1000), partida("B", 3000)], { alternativas: true }));
    expect(r.alternativas).toBe(true);
    expect(r.bloques!.map((b) => b.partidas)).toEqual([["A"], ["B"]]);
  });

  it("el IVA va sobre el subtotal del bloque, no partida por partida", () => {
    // 100.03 × 16 % = 16.0048 → 16.00 cada una; 200.06 × 16 % = 32.0096 → 32.01.
    const r = calcularCotizacion(porPartida([partida("A", 100.03), partida("B", 100.03)]));
    expect(r.bloques![0]).toMatchObject({ subtotal: 200.06, iva: 32.01, total: 232.07 });
  });

  it("el subtotal del bloque es la suma de los importes que ve el cliente", () => {
    // 1,000 en 3 piezas: unitario 333.33, importe 999.99.
    const r = calcularCotizacion(porPartida([partida("A", 1000, { cantidad: 3 }), partida("B", 0.01)]));
    expect(r.bloques![0].subtotal).toBe(1000);
  });

  it("usa el IVA de la versión", () => {
    const r = calcularCotizacion(porPartida([partida("A", 1000)], { ivaPct: 8 }));
    expect(r.bloques![0].iva).toBe(80);
  });

  it("un bloque en negativo avisa con su moneda", () => {
    const r = calcularCotizacion(porPartida([partida("A", 100, { moneda: "USD", ajuste: -300 })]));
    expect(r.avisos).toContain("El subtotal en USD cierra en -200.00, en negativo. Así no es cobrable.");
  });

  it("sin partidas no hay bloques ni montos", () => {
    const r = calcularCotizacion(porPartida([]));
    expect(r.bloques).toEqual([]);
    expect(r.montos).toEqual({ MXN: null, USD: null });
    expect([r.moneda, r.subtotal, r.iva, r.total]).toEqual(["MXN", 0, 0, 0]);
  });
});

describe("el monto de cada moneda", () => {
  const partidas = [
    partida("M1", 1000),
    partida("M2", 3000),
    partida("U1", 100, { moneda: "USD" }),
    partida("U2", 50, { moneda: "USD" }),
  ];

  it("sin la marca, la suma de cada moneda: el total de su bloque", () => {
    const r = calcularCotizacion(porPartida(partidas));
    expect(r.montos).toEqual({ MXN: 4640, USD: 174 });
  });

  // Antes del 29 dic contaba la mayor de cada moneda (3,480 MXN y 116 USD).
  // Ahora cuenta una sola: 116 USD son 2,320 MXN a 20, menos que 3,480.
  it("con la marca, solo la alternativa mayor, comparada con el tipo de cambio", () => {
    const r = calcularCotizacion(porPartida(partidas, { alternativas: true }));
    expect(r.montos).toEqual({ MXN: 3480, USD: null });
  });

  it("una moneda sin partidas queda vacía, no en cero", () => {
    const r = calcularCotizacion(porPartida([partida("U1", 100, { moneda: "USD" })]));
    expect(r.montos).toEqual({ MXN: null, USD: 116 });
  });

  it("montosDeBloques toma el mayor de cada moneda", () => {
    expect(
      montosDeBloques([
        { moneda: "MXN", partidas: ["a"], subtotal: 0, iva: 0, total: 10 },
        { moneda: "MXN", partidas: ["b"], subtotal: 0, iva: 0, total: 30 },
        { moneda: "MXN", partidas: ["c"], subtotal: 0, iva: 0, total: 20 },
      ]),
    ).toEqual({ MXN: 30, USD: null });
  });
});

describe("los totales sueltos en modo por partida", () => {
  it("son el bloque de la moneda de la cotización, y su costo solo el de esas partidas", () => {
    const r = calcularCotizacion(
      porPartida([partida("U1", 100, { moneda: "USD" }), partida("M1", 1000), partida("M2", 3000)], { asesoriaPct: 10 }),
    );
    expect([r.moneda, r.subtotal, r.iva, r.total]).toEqual(["MXN", 4400, 704, 5104]);
    expect([r.costoTotal, r.asesoria]).toEqual([4000, 400]);
  });

  it("con alternativas, la partida mayor de esa moneda", () => {
    const r = calcularCotizacion(porPartida([partida("A", 1000), partida("B", 3000)], { alternativas: true }));
    expect([r.subtotal, r.costoTotal]).toEqual([3000, 3000]);
  });

  it("si dos alternativas empatan, la primera", () => {
    // Las dos cierran en 1,000, pero la segunda cuesta 900 y se ajusta.
    const r = calcularCotizacion(
      porPartida([partida("A", 1000), partida("B", 900, { ajuste: 100 })], { alternativas: true }),
    );
    expect([r.subtotal, r.costoTotal]).toEqual([1000, 1000]);
  });

  it("si no hay partidas en la moneda de la cotización, la primera que haya", () => {
    const r = calcularCotizacion(porPartida([partida("U1", 100, { moneda: "USD" })]));
    expect([r.moneda, r.subtotal]).toEqual(["USD", 100]);
  });
});

describe("los gastos en modo por partida", () => {
  const conGasto = (extra: Partial<EntradaCotizacion> = {}) =>
    porPartida(
      [partida("U1", 100, { moneda: "USD" }), partida("U2", 100, { moneda: "USD" }), partida("M1", 1000)],
      { gastos: [{ codigo: "G", cantidad: 1, costo: 900 }], reparto: "IGUAL", ...extra },
    );

  it("sin tipo de cambio, varias partidas fuera del reparto se nombran juntas", () => {
    const r = calcularCotizacion(conGasto({ tipoCambio: undefined }));
    expect(de(r, "M1").gastoAsignado).toBe(900);
    expect(r.avisos).toContain(
      "Los gastos están en MXN y no hay tipo de cambio: las partidas 1, 2 no reciben gastos generales. " +
        "Se repartieron entre las de MXN.",
    );
  });

  it("si ninguna puede recibirlos, se dice que quedaron sin repartir", () => {
    const r = calcularCotizacion(
      porPartida([partida("U1", 100, { moneda: "USD" })], {
        tipoCambio: undefined,
        gastos: [{ codigo: "G", cantidad: 1, costo: 900 }],
      }),
    );
    expect(de(r, "U1").gastoAsignado).toBe(0);
    expect(r.avisos).toContain(
      "Los gastos están en MXN y no hay tipo de cambio: la partida 1 no recibe gastos generales. " +
        "Quedaron sin repartir.",
    );
  });

  it("un gasto dirigido a una partida de otra moneda se convierte", () => {
    const r = calcularCotizacion(
      porPartida([partida("U1", 100, { moneda: "USD" })], {
        gastos: [{ codigo: "G", cantidad: 1, costo: 900, destino: { partida: "U1" } }],
      }),
    );
    expect(de(r, "U1").gastoAsignado).toBe(45);
  });

  it("sin tipo de cambio, el gasto dirigido queda fuera y se avisa", () => {
    const r = calcularCotizacion(
      porPartida([partida("U1", 100, { moneda: "USD" })], {
        tipoCambio: undefined,
        gastos: [{ codigo: "G", cantidad: 1, costo: 900, destino: { partida: "U1" } }],
      }),
    );
    expect(de(r, "U1").gastoAsignado).toBe(0);
    expect(r.avisos).toContain(
      "Los gastos dirigidos a la partida 1 están en MXN y ella cierra en USD. " +
        "Sin tipo de cambio no se pueden convertir: quedaron fuera.",
    );
  });

  it("gastos en dólares para una partida en pesos se multiplican", () => {
    const r = calcularCotizacion(conGasto({ monedaGastos: "USD", gastos: [{ codigo: "G", cantidad: 1, costo: 30 }] }));
    expect(de(r, "M1").gastoAsignado).toBe(200);
    expect(de(r, "U1").gastoAsignado).toBe(10);
  });

  it("proporcional con gastos en dólares: la partida en pesos pesa dividida", () => {
    // Pesos en USD: 100, 100 y 1,000 / 20 = 50 → 250 USD se reparten 100, 100 y 50.
    const r = calcularCotizacion(
      conGasto({ monedaGastos: "USD", reparto: "PROPORCIONAL", gastos: [{ codigo: "G", cantidad: 1, costo: 250 }] }),
    );
    expect([de(r, "U1").gastoAsignado, de(r, "U2").gastoAsignado]).toEqual([100, 100]);
    expect(de(r, "M1").gastoAsignado).toBe(1000);
  });

  it("si todas renuncian a los generales, se avisa que quedaron sin repartir", () => {
    const r = calcularCotizacion(
      porPartida([partida("M1", 1000, { recibeGastosGenerales: false })], {
        gastos: [{ codigo: "G", cantidad: 1, costo: 900 }],
      }),
    );
    expect(de(r, "M1").gastoAsignado).toBe(0);
    expect(r.avisos).toEqual(["Hay gastos generales y ninguna partida los recibe. Quedaron sin repartir."]);
  });

  it("una partida que no recibe generales sigue fuera, tenga o no tipo de cambio", () => {
    const r = calcularCotizacion(
      porPartida([partida("U1", 100, { moneda: "USD", recibeGastosGenerales: false }), partida("M1", 1000)], {
        gastos: [{ codigo: "G", cantidad: 1, costo: 900 }],
      }),
    );
    expect(de(r, "U1").gastoAsignado).toBe(0);
    expect(de(r, "M1").gastoAsignado).toBe(900);
    expect(r.avisos.some((a) => a.includes("no hay tipo de cambio"))).toBe(false);
  });
});

describe("el tipo de cambio para mandar a revisión", () => {
  it("falta si hay una partida en USD y ningún tipo", () => {
    expect(faltaTipoCambio(porPartida([partida("U1", 100, { moneda: "USD" })], { tipoCambio: undefined }))).toBe(true);
  });

  it("también si la partida hereda el USD de la cotización", () => {
    expect(faltaTipoCambio(porPartida([partida("A", 100)], { moneda: "USD", tipoCambio: undefined }))).toBe(true);
  });

  it("un tipo en 0 no cuenta como capturado", () => {
    expect(faltaTipoCambio(porPartida([partida("U1", 100, { moneda: "USD" })], { tipoCambio: { valor: 0, origen: "BANXICO" } }))).toBe(true);
  });

  it("todo en pesos no lo necesita", () => {
    expect(faltaTipoCambio(porPartida([partida("A", 100)], { tipoCambio: undefined }))).toBe(false);
  });

  it("con tipo capturado, no falta y no avisa", () => {
    const e = porPartida([partida("U1", 100, { moneda: "USD" })]);
    expect(faltaTipoCambio(e)).toBe(false);
    expect(calcularCotizacion(e).avisos).toEqual([]);
  });
});

// Decisión de noviembre, confirmada el 29 dic: con alternativas, los gastos
// generales se reparten entre ellas como en el Apps Script (la 280: 30,000 →
// 15,000 a cada una). La marca cambia los bloques y el monto, no el reparto.
describe("los gastos con alternativas", () => {
  const dos = (extra: Partial<EntradaCotizacion>) =>
    porPartida([partida("A", 1000), partida("B", 3000)], {
      gastos: [{ codigo: "G", cantidad: 1, costo: 900 }],
      ...extra,
    });

  it("igual: cada alternativa recibe su parte", () => {
    const r = calcularCotizacion(dos({ alternativas: true, reparto: "IGUAL" }));
    expect(r.partidas.map((p) => p.gastoAsignado)).toEqual([450, 450]);
  });

  it("con o sin la marca, el reparto es el mismo, igual o proporcional", () => {
    for (const reparto of ["IGUAL", "PROPORCIONAL"] as const) {
      const con = calcularCotizacion(dos({ alternativas: true, reparto }));
      const sin = calcularCotizacion(dos({ alternativas: false, reparto }));
      expect(con.partidas.map((p) => p.gastoAsignado)).toEqual(sin.partidas.map((p) => p.gastoAsignado));
    }
    const prop = calcularCotizacion(dos({ alternativas: true, reparto: "PROPORCIONAL" }));
    expect(prop.partidas.map((p) => p.gastoAsignado)).toEqual([225, 675]);
  });
});

// Decisión del 29 dic: con alternativas en monedas distintas, «la mayor» se
// decide con el tipo de cambio de la cotización. Cuenta UNA, en su moneda.
describe("alternativas en monedas distintas", () => {
  const mezcla = (tc: number | undefined) =>
    porPartida([partida("M", 10000), partida("U", 600, { moneda: "USD" })], {
      alternativas: true,
      tipoCambio: tc ? { valor: tc, origen: "BANXICO" } : undefined,
    });

  it("a 20 pesos, la de 600 USD (12,000 MXN) es la mayor: el monto es solo en dólares", () => {
    const r = calcularCotizacion(mezcla(20));
    expect(r.montos).toEqual({ MXN: null, USD: 696 });
    expect([r.moneda, r.subtotal, r.total]).toEqual(["USD", 600, 696]);
  });

  it("a 15 pesos (9,000 MXN), la mayor es la de pesos", () => {
    const r = calcularCotizacion(mezcla(15));
    expect(r.montos).toEqual({ MXN: 11600, USD: null });
    expect([r.moneda, r.subtotal, r.total]).toEqual(["MXN", 10000, 11600]);
  });

  it("sin tipo de cambio no se elige: no se manda a revisión y se avisa", () => {
    const e = mezcla(undefined);
    expect(faltaTipoCambio(e)).toBe(true);
    expect(calcularCotizacion(e).avisos).toContain(AVISO_FALTA_TIPO_CAMBIO);
  });

  it("sin la marca, las dos monedas cuentan, cada una con su bloque (la 078)", () => {
    const r = calcularCotizacion({ ...mezcla(20), alternativas: false });
    expect(r.montos).toEqual({ MXN: 11600, USD: 696 });
  });

  it("alternativaMayor: en una sola moneda no pide tipo de cambio; con empate, la primera", () => {
    const b = (moneda: "MXN" | "USD", total: number, id: string) => ({ moneda, partidas: [id], subtotal: 0, iva: 0, total });
    expect(alternativaMayor([b("MXN", 10, "a"), b("MXN", 30, "b")], null)?.partidas).toEqual(["b"]);
    expect(alternativaMayor([b("MXN", 30, "a"), b("MXN", 30, "b")], null)?.partidas).toEqual(["a"]);
    expect(alternativaMayor([b("MXN", 30, "a"), b("USD", 2, "b")], null)).toBeNull();
    expect(alternativaMayor([b("MXN", 30, "a"), b("USD", 2, "b")], 20)?.partidas).toEqual(["b"]);
  });
});

/**
 * Decisión del 29 dic: si hace falta convertir cualquier cosa y no hay tipo de
 * cambio, no se manda a revisión, en los dos modos. El motor toma esos
 * importes como 0 o los deja fuera, y el precio saldría corto sin que nadie lo
 * decidiera.
 */
describe("sin tipo de cambio, cualquier conversión pendiente detiene la revisión", () => {
  const general = (extra: Partial<EntradaCotizacion> = {}): EntradaCotizacion => ({
    moneda: "MXN",
    partidas: [partida("A", 1000)],
    ...extra,
  });
  const gasto = { codigo: "G", cantidad: 1, costo: 50 };

  // El caso que preguntó Eduardo: sí pasa en «Un solo total». Antes de esto se
  // podía mandar a revisión con los gastos fuera.
  it("«Un solo total» con gastos en otra moneda: sin tipo, se pierden y no se manda", () => {
    const e = general({ monedaGastos: "USD", gastos: [gasto] });
    const r = calcularCotizacion(e);
    expect(de(r, "A").gastoAsignado).toBe(0);
    expect(r.avisos).toContain(
      "Los gastos están en USD y la cotización cierra en MXN. Sin tipo de cambio no se pueden repartir: quedaron fuera.",
    );
    expect(faltaTipoCambio(e)).toBe(true);
    expect(r.avisos).toContain(AVISO_FALTA_TIPO_CAMBIO);
  });

  it("con tipo de cambio esos gastos se convierten y ya no falta nada", () => {
    const e = general({ monedaGastos: "USD", gastos: [gasto], tipoCambio: { valor: 20, origen: "BANXICO" } });
    expect(de(calcularCotizacion(e), "A").gastoAsignado).toBe(1000);
    expect(faltaTipoCambio(e)).toBe(false);
  });

  it("«Un solo total» con un concepto en otra moneda: se toma como 0 y no se manda", () => {
    const e = general({ partidas: [partida("A", 100, { conceptos: [{ codigo: "A", cantidad: 1, costo: 100, monedaCosto: "USD" }] })] });
    expect(de(calcularCotizacion(e), "A").importe).toBe(0);
    expect(faltaTipoCambio(e)).toBe(true);
  });

  it("un gasto con su costo en otra moneda que la de los gastos, también", () => {
    expect(faltaTipoCambio(general({ gastos: [{ ...gasto, monedaCosto: "USD" }] }))).toBe(true);
  });

  // Hallazgo de la revisión: antes solo contaban las partidas en USD.
  it("«Totales por partida» todo en pesos con gastos en dólares, también", () => {
    const e = porPartida([partida("M1", 1000), partida("M2", 1000)], {
      monedaGastos: "USD",
      gastos: [gasto],
      tipoCambio: undefined,
    });
    expect(faltaTipoCambio(e)).toBe(true);
    expect(calcularCotizacion(e).avisos).toContain(AVISO_FALTA_TIPO_CAMBIO);
  });

  it("«Totales por partida» con un concepto en dólares dentro de una partida en pesos, también", () => {
    const e = porPartida(
      [partida("M1", 100, { conceptos: [{ codigo: "M1", cantidad: 1, costo: 100, monedaCosto: "USD" }] })],
      { tipoCambio: undefined },
    );
    expect(faltaTipoCambio(e)).toBe(true);
  });

  it("gastos en otra moneda que no van a ninguna partida no piden tipo de cambio", () => {
    expect(faltaTipoCambio(general({ monedaGastos: "USD" }))).toBe(false);
    expect(
      faltaTipoCambio(general({ monedaGastos: "USD", gastos: [gasto], partidas: [partida("A", 1000, { recibeGastosGenerales: false })] })),
    ).toBe(false);
  });

  // Un gasto dirigido llega a su partida aunque ella no reciba generales.
  it("un gasto dirigido cuenta aunque su partida no reciba generales", () => {
    const e = general({
      partidas: [partida("A", 1000, { recibeGastosGenerales: false })],
      monedaGastos: "USD",
      gastos: [{ ...gasto, destino: { partida: "A" } }],
    });
    expect(faltaTipoCambio(e)).toBe(true);
    expect(faltaTipoCambio({ ...e, monedaGastos: "MXN" })).toBe(false);
  });

  // Uno que apunta a una partida que no existe va a las generales, como en el reparto.
  it("un gasto dirigido a una partida que no existe se mira como general", () => {
    const e = general({
      partidas: [partida("A", 1000, { recibeGastosGenerales: false })],
      monedaGastos: "USD",
      gastos: [{ ...gasto, destino: { partida: "NO" } }],
    });
    expect(faltaTipoCambio(e)).toBe(false);
  });

  it("el aviso del motor dice qué falta", () => {
    expect(AVISO_FALTA_TIPO_CAMBIO).toBe(
      "Falta el tipo de cambio: sin él no se manda a revisión una cotización con partidas en USD " +
        "(en «Totales por partida») ni con importes que convertir entre MXN y USD.",
    );
  });
});

// Hallazgo de la revisión: con reparto MANUAL nadie se lleva la parte de la
// partida que sale del reparto, y el aviso decía que sí.
describe("sin tipo de cambio y con reparto a mano", () => {
  it("el aviso dice que lo repartido a mano a esa partida quedó fuera", () => {
    const r = calcularCotizacion(
      porPartida(
        [partida("U1", 100, { moneda: "USD", gastoManual: 300 }), partida("M1", 1000, { gastoManual: 600 })],
        { gastos: [{ codigo: "G", cantidad: 1, costo: 900 }], reparto: "MANUAL", tipoCambio: undefined },
      ),
    );
    expect(de(r, "M1").gastoAsignado).toBe(600);
    expect(r.avisos).toContain(
      "Los gastos están en MXN y no hay tipo de cambio: la partida 1 no recibe gastos generales. " +
        "Lo que se les repartió a mano quedó fuera.",
    );
  });
});

// Hallazgo de la tercera revisión: sin nada capturado a mano para esas
// partidas, decir que «quedó fuera» era falso.
describe("sin tipo de cambio, reparto a mano y nada capturado para la partida que sale", () => {
  it("el aviso no dice que se perdió algo", () => {
    const r = calcularCotizacion(
      porPartida(
        [partida("U1", 100, { moneda: "USD" }), partida("M1", 1000, { gastoManual: 900 })],
        { gastos: [{ codigo: "G", cantidad: 1, costo: 900 }], reparto: "MANUAL", tipoCambio: undefined },
      ),
    );
    expect(de(r, "M1").gastoAsignado).toBe(900);
    expect(r.avisos).toContain(
      "Los gastos están en MXN y no hay tipo de cambio: la partida 1 no recibe gastos generales.",
    );
  });
});
