import { describe, it, expect } from "vitest";
import {
  armadoDesdeFilas,
  calcularCotizacion,
  cambiarMonedaDePartida,
  entradaDeArmado,
  filasDeArmado,
  monedaDePartida,
  motivoParaNoMandarARevision,
  motivoParaNoVerDocumento,
  MOTIVO_FALTA_TIPO_CAMBIO,
  MOTIVO_SIN_DOCUMENTO_POR_PARTIDA,
  AVISO_VISTA_PREVIA_POR_PARTIDA,
  alternativaQueCuenta,
  cambiarModo,
  cambiarMonedaDeCotizacion,
  cambiarMonedaDeGastos,
  avisoDeTipoCambio,
  juntarAvisos,
  totalesVisibles,
  MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA,
  PorcentajeFueraDeRango,
  avisoDeVistaPrevia,
  type Armado,
  type FilasArmado,
} from "@/src/lib/cotizador";

/**
 * «Totales por partida» desde el armado: lo que la 0009 guarda, cómo se lee,
 * cómo llega al motor y lo que todavía no deja hacer. El motor en sí está en
 * `por-partida.test.ts` y en los casos dorados.
 */

// Filas como las devuelve Postgres, ANTES de la 0009: sin los campos nuevos.
const armadoFila = (sobre: Partial<FilasArmado["armado"]> = {}): FilasArmado["armado"] => ({
  numero: 501, anio: 2027, version: 0,
  moneda: "MXN", moneda_gastos: "MXN", reparto_gastos: "IGUAL",
  asesoria_pct: "10.000000", iva_pct: "16.000000",
  tipo_cambio: "20.000000", tipo_cambio_origen: "BANXICO", tipo_cambio_motivo: null,
  condiciones: null, documento: null,
  ...sobre,
});

const partidaFila = (id: string, orden: number, sobre: Partial<FilasArmado["partidas"][number]> = {}) => ({
  id, orden, titulo: `Partida ${orden}`, descripcion: null,
  cantidad: "1.000000", unidad: "servicio", ajuste: "0.000000",
  precio_unitario_final: null, recibe_gastos_generales: true, gasto_manual: null,
  formato: "NORMAL", notas: null,
  ...sobre,
});

const conceptoFila = (id: string, partida: string, costo: string) => ({
  id, partida_id: partida, codigo: id, descripcion_libre: null,
  cantidad: "1.000000", unidad: "servicio", costo, costo_catalogo: costo,
  utilidad_pct: "0.000000", moneda_costo: null,
  horas_por_dia: null, dias_por_semana: null, ingenieros: null, semanas: null,
  tarifa_hora: null, nodos: null, base_nodos: null, orden: 1,
});

const leer = (armado: Partial<FilasArmado["armado"]> = {}, partidas = [partidaFila("P1", 1), partidaFila("P2", 2)]) =>
  armadoDesdeFilas({
    armado: armadoFila(armado),
    partidas,
    conceptos: [conceptoFila("C1", "P1", "1000.000000"), conceptoFila("C2", "P2", "3000.000000")],
    gastos: [],
  }).armado;

describe("las cotizaciones que ya existen (filas sin la 0009)", () => {
  it("se leen como «Un solo total», sin alternativas, y sus partidas heredan", () => {
    const a = leer();
    expect([a.modo, a.alternativas]).toEqual(["GENERAL", false]);
    expect(a.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([[null, null], [null, null]]);
  });

  it("llegan al motor exactamente como antes: sin modo y sin campos por partida", () => {
    const e = entradaDeArmado(leer());
    expect(e.modo).toBeUndefined();
    expect(e.alternativas).toBeUndefined();
    expect(e.partidas.every((p) => p.moneda === undefined && p.asesoriaPct === undefined)).toBe(true);
  });
});

describe("lo que guarda la 0009", () => {
  const porPartida = () =>
    leer({ modo: "POR_PARTIDA", alternativas: true }, [
      partidaFila("P1", 1, { moneda: "USD", asesoria_pct: "0.000000" }),
      partidaFila("P2", 2, { moneda: null, asesoria_pct: null }),
    ]);

  it("se lee: modo, alternativas, y la moneda y el % de cada partida", () => {
    const a = porPartida();
    expect([a.modo, a.alternativas]).toEqual(["POR_PARTIDA", true]);
    // Un 0 escrito es 0; NULL hereda. No son lo mismo.
    expect(a.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([["USD", 0], [null, null]]);
  });

  /** Si esto se rompe, la cotización pierde su modo cada vez que se autoguarda. */
  it("la ida y vuelta conserva los cuatro campos", () => {
    const filas = filasDeArmado(porPartida());
    expect([filas.armado.modo, filas.armado.alternativas]).toEqual(["POR_PARTIDA", true]);
    expect(filas.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([["USD", "0.000000"], [null, null]]);

    const vuelta = leer({ modo: filas.armado.modo, alternativas: filas.armado.alternativas }, [
      partidaFila("P1", 1, { moneda: filas.partidas[0].moneda, asesoria_pct: filas.partidas[0].asesoriaPct }),
      partidaFila("P2", 2, { moneda: filas.partidas[1].moneda, asesoria_pct: filas.partidas[1].asesoriaPct }),
    ]);
    expect(vuelta.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([["USD", 0], [null, null]]);
  });

  // La ruta no valida el cuerpo: lo que se escribe pasa por aquí.
  it("lo que llegue raro de la pantalla se reduce a los valores válidos", () => {
    const raro = {
      ...porPartida(),
      modo: "OTRO",
      alternativas: "sí",
      partidas: porPartida().partidas.map((p) => ({ ...p, moneda: "EUR" })),
    } as unknown as Armado;
    const filas = filasDeArmado(raro);
    expect([filas.armado.modo, filas.armado.alternativas]).toEqual(["GENERAL", false]);
    expect(filas.partidas.map((p) => p.moneda)).toEqual([null, null]);
  });
});

describe("del armado al motor", () => {
  it("en «Un solo total» la moneda y el % de cada partida se conservan sin llegar al motor", () => {
    const a = leer({ modo: "GENERAL" }, [partidaFila("P1", 1, { moneda: "USD", asesoria_pct: "50.000000" })]);
    expect(a.partidas[0].moneda).toBe("USD");
    expect(entradaDeArmado(a).partidas[0]).not.toHaveProperty("moneda");
    expect(entradaDeArmado(a).partidas[0]).not.toHaveProperty("asesoriaPct");
  });

  it("en «Totales por partida» llegan, con el modo y la marca", () => {
    const a = leer({ modo: "POR_PARTIDA", alternativas: true }, [
      partidaFila("P1", 1, { moneda: "USD", asesoria_pct: "5.000000" }),
      partidaFila("P2", 2),
    ]);
    const e = entradaDeArmado(a);
    expect([e.modo, e.alternativas]).toEqual(["POR_PARTIDA", true]);
    expect(e.partidas.map((p) => [p.moneda, p.asesoriaPct])).toEqual([["USD", 5], [undefined, undefined]]);
  });

  // Decisión del 29 dic: el % vacío hereda en vivo.
  it("una partida sin % propio sigue al % general cuando este cambia", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const r10 = calcularCotizacion(entradaDeArmado(a));
    const r20 = calcularCotizacion(entradaDeArmado({ ...a, asesoriaPct: 20 }));
    expect(r10.partidas.map((p) => p.asesoriaPct)).toEqual([10, 10]);
    expect(r20.partidas.map((p) => p.asesoriaPct)).toEqual([20, 20]);
  });
});

describe("la moneda de una partida", () => {
  it("es la suya solo en «Totales por partida»", () => {
    const a = leer({ modo: "POR_PARTIDA" }, [partidaFila("P1", 1, { moneda: "USD" }), partidaFila("P2", 2)]);
    expect(a.partidas.map((p) => monedaDePartida(a, p))).toEqual(["USD", "MXN"]);
    expect(monedaDePartida({ ...a, modo: "GENERAL" }, a.partidas[0])).toBe("MXN");
  });

  /**
   * El riesgo de fondo: un concepto sin moneda está en la de su partida. Sin
   * fijarla, cambiar la partida a USD leería sus 1,000 pesos como 1,000
   * dólares: veinte veces el precio, sin que nadie lo decida.
   */
  it("cambiarla no mueve los costos: el precio pasa a la moneda nueva con el tipo de cambio", () => {
    const a = leer({ modo: "POR_PARTIDA", asesoria_pct: "0.000000" });
    const antes = calcularCotizacion(entradaDeArmado(a)).partidas[0];
    expect([antes.moneda, antes.importe]).toEqual(["MXN", 1000]);

    const enDolares = { ...a, partidas: [cambiarMonedaDePartida(a, a.partidas[0], "USD").partida, a.partidas[1]] };
    expect(enDolares.partidas[0].conceptos[0].monedaCosto).toBe("MXN");
    const despues = calcularCotizacion(entradaDeArmado(enDolares)).partidas[0];
    expect([despues.moneda, despues.importe]).toEqual(["USD", 50]);
  });

  it("un concepto que ya traía su moneda no se toca", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const p = { ...a.partidas[0], conceptos: [{ ...a.partidas[0].conceptos[0], monedaCosto: "USD" as const }] };
    expect(cambiarMonedaDePartida(a, p, "USD").partida.conceptos[0].monedaCosto).toBe("USD");
  });

  // Decisión del 29 dic, opción (b): el precio final y el ajuste están en la
  // moneda de la partida y son decisiones comerciales; no se convierten.
  it("cambiarla borra el precio final y el ajuste, y el aviso dice qué y en qué moneda", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const p = { ...a.partidas[0], precioUnitarioFinal: 50000, ajuste: 120.5 };
    const r = cambiarMonedaDePartida(a, p, "USD");
    expect([r.partida.precioUnitarioFinal, r.partida.ajuste, r.partida.moneda]).toEqual([null, 0, "USD"]);
    expect(r.aviso).toBe(
      "La partida «Partida 1» pasó de MXN a USD: se borraron su precio final (50,000.00 MXN) " +
        "y su ajuste (120.50 MXN). Vuelve a capturarlos en USD.",
    );
  });

  it("con solo uno de los dos, el aviso nombra ese, en singular", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const r = cambiarMonedaDePartida(a, { ...a.partidas[0], ajuste: -10 }, "USD");
    expect(r.aviso).toBe("La partida «Partida 1» pasó de MXN a USD: se borró su ajuste (-10.00 MXN). Vuelve a capturarlo en USD.");
  });

  it("sin precio final ni ajuste no hay nada que avisar", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    expect(cambiarMonedaDePartida(a, a.partidas[0], "USD").aviso).toBeNull();
  });

  // De «hereda MXN» a «MXN» escrito la moneda no cambia: nada se borra.
  it("si la moneda efectiva no cambia, no borra nada", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const p = { ...a.partidas[0], precioUnitarioFinal: 50000, ajuste: 5 };
    const r = cambiarMonedaDePartida(a, p, "MXN");
    expect([r.partida.precioUnitarioFinal, r.partida.ajuste, r.partida.moneda, r.aviso]).toEqual([50000, 5, "MXN", null]);
  });
});

/**
 * Hallazgo de la revisión del 29 dic: el modo decide la moneda de cada partida
 * (en «Un solo total» todas cierran en la de la cotización). Cambiarlo a pelo
 * leía 100 dólares como 100 pesos, o al revés.
 */
describe("cambiar el modo no mueve ningún precio", () => {
  // Cotización en MXN con una partida en USD y un concepto vacío (100 USD del
  // catálogo, que coincide con la moneda de su partida).
  const conPartidaEnDolares = () => {
    const a = leer({ modo: "POR_PARTIDA", asesoria_pct: "0.000000" }, [partidaFila("P1", 1, { moneda: "USD" })]);
    return { ...a, partidas: [{ ...a.partidas[0], conceptos: [{ ...a.partidas[0].conceptos[0], costo: 100 }] }] };
  };

  it("de «Totales por partida» a «Un solo total»: los 100 USD siguen siendo dólares", () => {
    const a = conPartidaEnDolares();
    expect(calcularCotizacion(entradaDeArmado(a)).partidas[0].importe).toBe(100);

    const { armado } = cambiarModo(a, "GENERAL");
    expect(armado.modo).toBe("GENERAL");
    expect(armado.partidas[0].conceptos[0].monedaCosto).toBe("USD");
    // A 20 pesos: 2,000 MXN, no 100.
    const r = calcularCotizacion(entradaDeArmado(armado)).partidas[0];
    expect([r.moneda, r.importe]).toEqual(["MXN", 2000]);
  });

  it("de «Un solo total» a «Totales por partida»: lo agregado en pesos sigue en pesos", () => {
    // La partida guardó USD de antes, pero en «Un solo total» cierra en MXN.
    const a = { ...conPartidaEnDolares(), modo: "GENERAL" as const };
    const enPesos = { ...a, partidas: [{ ...a.partidas[0], conceptos: [{ ...a.partidas[0].conceptos[0], costo: 2000 }] }] };
    expect(calcularCotizacion(entradaDeArmado(enPesos)).partidas[0].importe).toBe(2000);

    const { armado } = cambiarModo(enPesos, "POR_PARTIDA");
    expect(armado.partidas[0].conceptos[0].monedaCosto).toBe("MXN");
    // De vuelta en su moneda, USD: 2,000 MXN son 100 USD, no 2,000.
    const r = calcularCotizacion(entradaDeArmado(armado)).partidas[0];
    expect([r.moneda, r.importe]).toEqual(["USD", 100]);
  });

  it("la partida que cambia de moneda pierde precio final y ajuste, con aviso; la que no, los conserva", () => {
    const a = leer({ modo: "POR_PARTIDA" }, [partidaFila("P1", 1, { moneda: "USD" }), partidaFila("P2", 2)]);
    const conPrecios = {
      ...a,
      partidas: a.partidas.map((p) => ({ ...p, precioUnitarioFinal: 900, ajuste: 0 })),
    };
    const { armado, avisos } = cambiarModo(conPrecios, "GENERAL");
    expect(armado.partidas.map((p) => p.precioUnitarioFinal)).toEqual([null, 900]);
    expect(avisos).toEqual([
      "La partida «Partida 1» pasó de USD a MXN: se borró su precio final (900.00 USD). Vuelve a capturarlo en MXN.",
    ]);
  });

  it("volver al mismo modo no toca nada", () => {
    const a = conPartidaEnDolares();
    const { armado, avisos } = cambiarModo(a, "POR_PARTIDA");
    expect(armado.partidas[0].conceptos[0].monedaCosto).toBeNull();
    expect(avisos).toEqual([]);
  });
});

describe("la alternativa que se marca en «Totales»", () => {
  const alternativas = (tc: number | undefined) =>
    calcularCotizacion({
      modo: "POR_PARTIDA",
      alternativas: true,
      moneda: "MXN",
      ...(tc ? { tipoCambio: { valor: tc, origen: "BANXICO" as const } } : {}),
      partidas: [
        { id: "M", cantidad: 1, conceptos: [{ codigo: "M", cantidad: 1, costo: 1000 }] },
        { id: "U", cantidad: 1, moneda: "USD", conceptos: [{ codigo: "U", cantidad: 1, costo: 100 }] },
      ],
    });

  it("con tipo de cambio, la mayor comparada en pesos", () => {
    expect(alternativaQueCuenta(alternativas(20), 20)?.partidas).toEqual(["U"]);
    expect(alternativaQueCuenta(alternativas(5), 5)?.partidas).toEqual(["M"]);
  });

  // Hallazgo de la revisión: antes quedaba marcada la primera, sin que nadie la eligiera.
  it("sin tipo de cambio y en monedas distintas no se marca ninguna", () => {
    expect(alternativaQueCuenta(alternativas(undefined), undefined)).toBeNull();
  });

  it("sin la marca de alternativas tampoco", () => {
    expect(alternativaQueCuenta({ ...alternativas(20), alternativas: false }, 20)).toBeNull();
  });
});

describe("el % de asesoría de una partida al guardar", () => {
  it("fuera de 0–100 se rechaza con un error que dice cuál, antes de llegar a la base", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const malo = { ...a, partidas: [a.partidas[0], { ...a.partidas[1], asesoriaPct: 125 }] };
    expect(() => filasDeArmado(malo)).toThrow(PorcentajeFueraDeRango);
    expect(() => filasDeArmado(malo)).toThrow("La asesoría de la partida 2 es 125 %: tiene que estar entre 0 y 100.");
    expect(() => filasDeArmado({ ...malo, partidas: [{ ...a.partidas[0], asesoriaPct: -1 }] })).toThrow(PorcentajeFueraDeRango);
  });

  it("0, 100 y vacío se guardan", () => {
    const a = leer({ modo: "POR_PARTIDA" });
    const bordes = { ...a, partidas: [{ ...a.partidas[0], asesoriaPct: 0 }, { ...a.partidas[1], asesoriaPct: 100 }] };
    expect(filasDeArmado(bordes).partidas.map((p) => p.asesoriaPct)).toEqual(["0.000000", "100.000000"]);
    expect(filasDeArmado(a).partidas.map((p) => p.asesoriaPct)).toEqual([null, null]);
  });
});

// En «Totales por partida» el total suelto es solo el bloque que cuenta: en la
// vista previa parecería el total de todo. Se esconde y se avisa (29 dic).
describe("la vista previa en «Totales por partida»", () => {
  it("no enseña el total único: lleva el aviso, con el texto acordado", () => {
    const r = calcularCotizacion(entradaDeArmado(leer({ modo: "POR_PARTIDA" })));
    expect(avisoDeVistaPrevia(r)).toBe(AVISO_VISTA_PREVIA_POR_PARTIDA);
    expect(AVISO_VISTA_PREVIA_POR_PARTIDA).toBe(
      "Modo por partida: la vista previa por moneda llega en la siguiente entrega; " +
        "esta cotización todavía no se puede mandar.",
    );
  });

  it("en «Un solo total» enseña el total como siempre", () => {
    expect(avisoDeVistaPrevia(calcularCotizacion(entradaDeArmado(leer())))).toBeNull();
  });

  // Lo congelado antes del modo por partida no trae `modo`: es «Un solo total».
  it("un resultado sin modo cuenta como «Un solo total»", () => {
    expect(avisoDeVistaPrevia({})).toBeNull();
  });
});

describe("lo que «Totales por partida» todavía no deja hacer (hasta el PR B)", () => {
  const entrada = (armado: Partial<FilasArmado["armado"]>, partidas?: ReturnType<typeof partidaFila>[]) =>
    entradaDeArmado(leer(armado, partidas));

  it("en «Un solo total», nada", () => {
    expect(motivoParaNoVerDocumento(entrada({}))).toBeNull();
    expect(motivoParaNoMandarARevision(entrada({}))).toBeNull();
  });

  it("en «Totales por partida», ni ver el documento ni mandar a revisión", () => {
    const e = entrada({ modo: "POR_PARTIDA" });
    expect(motivoParaNoVerDocumento(e)).toBe(MOTIVO_SIN_DOCUMENTO_POR_PARTIDA);
    expect(motivoParaNoMandarARevision(e)).toBe(MOTIVO_SIN_DOCUMENTO_POR_PARTIDA);
  });

  // Va primero porque es lo que quien cotiza puede arreglar hoy, y se queda
  // cuando llegue el documento. Cubre también las alternativas en monedas
  // distintas: sin tipo de cambio no hay cómo saber cuál es la mayor.
  it("sin tipo de cambio y con partidas en USD, el motivo es el tipo de cambio", () => {
    const e = entrada(
      { modo: "POR_PARTIDA", alternativas: true, tipo_cambio: null, tipo_cambio_origen: null },
      [partidaFila("P1", 1), partidaFila("P2", 2, { moneda: "USD" })],
    );
    expect(motivoParaNoMandarARevision(e)).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
  });
});

/**
 * Hallazgo de la segunda revisión y decisión del 29 dic: cambiar la moneda de
 * la cotización cambia la de toda partida que la hereda —en «Un solo total»,
 * todas— y se trata igual que un cambio a mano, en los dos modos. Antes, en
 * «Un solo total», 1,000 pesos pasaban a leerse como 1,000 dólares.
 */
describe("cambiar la moneda de la cotización no mueve ningún precio", () => {
  const sinAsesoria = (sobre: Partial<FilasArmado["armado"]> = {}, partidas?: ReturnType<typeof partidaFila>[]) =>
    leer({ asesoria_pct: "0.000000", ...sobre }, partidas);

  it("«Un solo total» de MXN a USD: los 1,000 pesos siguen siendo pesos (50 USD a 20)", () => {
    const a = sinAsesoria();
    const { armado, avisos } = cambiarMonedaDeCotizacion(a, "USD");
    expect(armado.moneda).toBe("USD");
    expect(armado.partidas.map((p) => p.conceptos[0].monedaCosto)).toEqual(["MXN", "MXN"]);
    const r = calcularCotizacion(entradaDeArmado(armado));
    expect(r.partidas.map((p) => [p.moneda, p.importe])).toEqual([["USD", 50], ["USD", 150]]);
    expect(avisos).toEqual([]);
  });

  it("«Un solo total» de USD a MXN: los 1,000 dólares siguen siendo dólares (20,000 MXN a 20)", () => {
    const a = sinAsesoria({ moneda: "USD", moneda_gastos: "USD" });
    const { armado } = cambiarMonedaDeCotizacion(a, "MXN");
    expect(armado.partidas.map((p) => p.conceptos[0].monedaCosto)).toEqual(["USD", "USD"]);
    const r = calcularCotizacion(entradaDeArmado(armado));
    expect(r.partidas.map((p) => [p.moneda, p.importe])).toEqual([["MXN", 20000], ["MXN", 60000]]);
  });

  it("borra el precio final y el ajuste de cada partida, con un aviso por partida", () => {
    const a = sinAsesoria();
    const conPrecios = {
      ...a,
      partidas: [{ ...a.partidas[0], precioUnitarioFinal: 50000 }, { ...a.partidas[1], ajuste: 120.5 }],
    };
    const { armado, avisos } = cambiarMonedaDeCotizacion(conPrecios, "USD");
    expect(armado.partidas.map((p) => [p.precioUnitarioFinal, p.ajuste])).toEqual([[null, 0], [null, 0]]);
    expect(avisos).toEqual([
      "La partida «Partida 1» pasó de MXN a USD: se borró su precio final (50,000.00 MXN). Vuelve a capturarlo en USD.",
      "La partida «Partida 2» pasó de MXN a USD: se borró su ajuste (120.50 MXN). Vuelve a capturarlo en USD.",
    ]);
  });

  it("en «Totales por partida» solo toca las que la heredan", () => {
    const a = sinAsesoria({ modo: "POR_PARTIDA" }, [partidaFila("P1", 1, { moneda: "USD" }), partidaFila("P2", 2)]);
    const conPrecios = { ...a, partidas: a.partidas.map((p) => ({ ...p, precioUnitarioFinal: 900 })) };
    const { armado, avisos } = cambiarMonedaDeCotizacion(conPrecios, "USD");
    expect(armado.partidas.map((p) => [p.moneda, p.precioUnitarioFinal, p.conceptos[0].monedaCosto])).toEqual([
      ["USD", 900, null],
      [null, null, "MXN"],
    ]);
    expect(avisos).toHaveLength(1);
  });

  it("la moneda de los gastos no se toca", () => {
    const a = sinAsesoria();
    expect(cambiarMonedaDeCotizacion(a, "USD").armado.monedaGastos).toBe("MXN");
  });

  it("elegir la misma moneda no toca nada", () => {
    const a = sinAsesoria();
    const p = { ...a, partidas: [{ ...a.partidas[0], precioUnitarioFinal: 50000 }, a.partidas[1]] };
    const { armado, avisos } = cambiarMonedaDeCotizacion(p, "MXN");
    expect(armado.partidas[0].precioUnitarioFinal).toBe(50000);
    expect(armado.partidas[0].conceptos[0].monedaCosto).toBeNull();
    expect(avisos).toEqual([]);
  });

  // Con los costos fijos en pesos, ahora hay que convertir: sin tipo de cambio
  // no se manda (decisión del 29 dic, la misma regla en los dos modos).
  it("después del cambio, sin tipo de cambio, «Mandar a revisión» lo pide", () => {
    const a = sinAsesoria({ tipo_cambio: null, tipo_cambio_origen: null });
    expect(motivoParaNoMandarARevision(entradaDeArmado(a))).toBeNull();
    const { armado } = cambiarMonedaDeCotizacion(a, "USD");
    expect(motivoParaNoMandarARevision(entradaDeArmado(armado))).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
  });
});

// Hallazgo de la segunda revisión: cambiar una partida sin nada que borrar se
// llevaba el aviso de la anterior antes de que alguien lo leyera.
describe("los avisos de borrado se juntan hasta «Entendido»", () => {
  it("un cambio sin aviso no se lleva los anteriores", () => {
    expect(juntarAvisos(["uno"], [null])).toEqual(["uno"]);
  });

  it("los nuevos se agregan al final, sin repetir", () => {
    expect(juntarAvisos(["uno"], ["dos", "uno", null, "tres"])).toEqual(["uno", "dos", "tres"]);
  });

  it("no cambia la lista que recibe", () => {
    const previos = ["uno"];
    juntarAvisos(previos, ["dos"]);
    expect(previos).toEqual(["uno"]);
  });
});

// Hallazgo de la segunda revisión: la cabecera, la tarjeta de la vista previa y
// «Asesoría repartida» enseñaban el bloque principal como si fuera el total.
describe("el total que se enseña fuera de la tabla de totales", () => {
  const dosMonedas = (sobre: Partial<FilasArmado["armado"]> = {}) =>
    calcularCotizacion(
      entradaDeArmado(leer({ modo: "POR_PARTIDA", ...sobre }, [partidaFila("P1", 1, { moneda: "USD" }), partidaFila("P2", 2)])),
    );

  it("en «Un solo total», el de siempre", () => {
    const r = calcularCotizacion(entradaDeArmado(leer()));
    expect(totalesVisibles(r, 20)).toEqual([{ etiqueta: "Total MXN", moneda: "MXN", total: 5104, asesoria: 400 }]);
  });

  it("en «Totales por partida», uno por moneda, cada uno con su asesoría", () => {
    const t = totalesVisibles(dosMonedas(), 20);
    expect(t).toHaveLength(2);
    expect(t).toEqual(
      expect.arrayContaining([
        { etiqueta: "Total USD", moneda: "USD", total: 1276, asesoria: 100 },
        { etiqueta: "Total MXN", moneda: "MXN", total: 3828, asesoria: 300 },
      ]),
    );
  });

  it("con alternativas, solo la que cuenta (1,100 USD a 20 son más que 3,300 MXN)", () => {
    expect(totalesVisibles(dosMonedas({ alternativas: true }), 20)).toEqual([
      { etiqueta: "Cuenta USD", moneda: "USD", total: 1276, asesoria: 100 },
    ]);
  });

  it("con alternativas en monedas distintas y sin tipo de cambio, ninguno", () => {
    const r = dosMonedas({ alternativas: true, tipo_cambio: null, tipo_cambio_origen: null });
    expect(totalesVisibles(r, undefined)).toEqual([]);
    expect(MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA).toBe("Sin tipo de cambio no se sabe cuál alternativa cuenta.");
  });
});

/**
 * Decisión del 29 dic: la moneda de los gastos se trata igual que la de la
 * cotización. Antes, cambiarla leía 5,000 MXN de viáticos como 5,000 USD.
 */
describe("cambiar la moneda de los gastos no mueve ningún monto", () => {
  const gasto = (id: string, costo: number, monedaCosto: "MXN" | "USD" | null = null) => ({
    id, codigo: "", descripcion: `Gasto ${id}`, cantidad: 1, costo, costoCatalogo: null,
    utilidadPct: 0, monedaCosto, destinoPartidaId: "",
  });
  const conGastos = () => {
    const a = leer({ asesoria_pct: "0.000000" });
    return { ...a, gastos: [gasto("G1", 5000), gasto("G2", 100, "USD")] };
  };

  it("de MXN a USD el precio no cambia: los 5,000 pesos siguen siendo pesos", () => {
    const a = conGastos();
    const antes = calcularCotizacion(entradaDeArmado(a));
    const { armado } = cambiarMonedaDeGastos(a, "USD");
    expect(armado.monedaGastos).toBe("USD");
    expect(armado.gastos.map((g) => g.monedaCosto)).toEqual(["MXN", "USD"]);
    const despues = calcularCotizacion(entradaDeArmado(armado));
    // En la moneda de los gastos: 5,000 MXN a 20 son 250 USD, más los 100 USD.
    expect(despues.totalGastos).toBe(350);
    expect(despues.total).toBe(antes.total);
  });

  it("de USD a MXN, igual: los dólares siguen siendo dólares", () => {
    const a = { ...conGastos(), monedaGastos: "USD" as const, gastos: [gasto("G1", 100)] };
    const antes = calcularCotizacion(entradaDeArmado(a));
    const { armado } = cambiarMonedaDeGastos(a, "MXN");
    expect(armado.gastos[0].monedaCosto).toBe("USD");
    expect(calcularCotizacion(entradaDeArmado(armado)).total).toBe(antes.total);
  });

  it("avisa de los gastos que se quedan en su moneda, en plural y en singular", () => {
    const a = { ...conGastos(), gastos: [gasto("G1", 5000), gasto("G2", 10)] };
    expect(cambiarMonedaDeGastos(a, "USD").avisos).toEqual([
      "Los gastos pasaron de MXN a USD: los 2 que están en MXN se quedan en MXN y se convierten con el tipo de cambio.",
    ]);
    expect(cambiarMonedaDeGastos(conGastos(), "USD").avisos).toEqual([
      "Los gastos pasaron de MXN a USD: el que está en MXN se queda en MXN y se convierte con el tipo de cambio.",
    ]);
  });

  // Hallazgo de la revisión de 9c50611: el aviso solo contaba los gastos sin
  // moneda, y uno fijado en una ida y vuelta anterior volvía a convertirse callado.
  it("en una ida y vuelta, el gasto ya fijado en la moneda anterior también se avisa", () => {
    const a = { ...conGastos(), gastos: [gasto("G1", 5000)] };
    const ida = cambiarMonedaDeGastos(a, "USD").armado;
    const vuelta = cambiarMonedaDeGastos(ida, "MXN");
    // De regreso, G1 ya está en MXN, que es la de los gastos: nada que convertir.
    expect(vuelta.avisos).toEqual([]);
    expect(cambiarMonedaDeGastos(vuelta.armado, "USD").avisos).toEqual([
      "Los gastos pasaron de MXN a USD: el que está en MXN se queda en MXN y se convierte con el tipo de cambio.",
    ]);
  });

  /**
   * Con un tipo de cambio que no divide exacto, la ida y vuelta redondea en
   * cada paso: 5,000 MXN son 290.12 USD; repartidos, 145.06 USD por partida, y
   * cada parte regresa como 2,500.04 MXN: 5,000.08 en total. Es propio de
   * redondear a centavos en cada paso (§2.1) y queda escrito en §6.11: el total
   * puede moverse unos centavos, nunca más.
   */
  it("con un tipo de cambio que no divide exacto, el total se mueve a lo más unos centavos", () => {
    const a = { ...conGastos(), tipoCambio: { valor: 17.2345, origen: "BANXICO" as const }, gastos: [gasto("G1", 5000)] };
    const antes = calcularCotizacion(entradaDeArmado(a));
    const despues = calcularCotizacion(entradaDeArmado(cambiarMonedaDeGastos(a, "USD").armado));
    expect(despues.totalGastos).toBe(290.12);
    expect(despues.partidas.map((p) => p.gastoAsignado)).toEqual([2500.04, 2500.04]);
    expect(Math.abs(despues.total - antes.total)).toBeLessThan(0.1);
    expect(despues.total).not.toBe(antes.total);
  });

  it("borra lo repartido a mano y dice cuánto era de cada partida", () => {
    const a = conGastos();
    const aMano = {
      ...a,
      gastos: [gasto("G2", 100, "USD")],
      reparto: "MANUAL" as const,
      partidas: [{ ...a.partidas[0], gastoManual: 300 }, { ...a.partidas[1], gastoManual: 1700.5 }],
    };
    const { armado, avisos } = cambiarMonedaDeGastos(aMano, "USD");
    expect(armado.partidas.map((p) => p.gastoManual)).toEqual([null, null]);
    expect(avisos).toEqual([
      "Los gastos pasaron de MXN a USD: se borró lo repartido a mano (" +
        "«Partida 1»: 300.00 MXN; «Partida 2»: 1,700.50 MXN). Vuelve a capturarlo en USD.",
    ]);
  });

  it("un gasto que ya estaba en la moneda nueva queda igual y deja de convertirse", () => {
    const a = conGastos();
    const { armado } = cambiarMonedaDeGastos(a, "USD");
    expect(armado.gastos[1]).toEqual(a.gastos[1]);
    expect(calcularCotizacion(entradaDeArmado(armado)).gastos[1].importe).toBe(100);
  });

  it("un reparto a mano en 0 se limpia sin aparecer en el aviso", () => {
    const a = conGastos();
    const aMano = {
      ...a,
      gastos: [gasto("G2", 100, "USD")],
      partidas: [{ ...a.partidas[0], gastoManual: 0 }, { ...a.partidas[1], gastoManual: 50 }],
    };
    const { armado, avisos } = cambiarMonedaDeGastos(aMano, "USD");
    expect(armado.partidas.map((p) => p.gastoManual)).toEqual([null, null]);
    expect(avisos).toEqual([
      "Los gastos pasaron de MXN a USD: se borró lo repartido a mano («Partida 2»: 50.00 MXN). Vuelve a capturarlo en USD.",
    ]);
  });

  it("elegir la misma moneda no toca nada", () => {
    const a = { ...conGastos(), partidas: conGastos().partidas.map((p) => ({ ...p, gastoManual: 5 })) };
    const r = cambiarMonedaDeGastos(a, "MXN");
    expect(r.armado).toBe(a);
    expect(r.avisos).toEqual([]);
  });

  it("después del cambio, sin tipo de cambio, hace falta uno para mandar a revisión", () => {
    const a = { ...conGastos(), tipoCambio: null, gastos: [gasto("G1", 5000)] };
    expect(motivoParaNoMandarARevision(entradaDeArmado(a))).toBeNull();
    const { armado } = cambiarMonedaDeGastos(a, "USD");
    expect(motivoParaNoMandarARevision(entradaDeArmado(armado))).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
  });
});

// Hallazgo de la tercera revisión: la sección de tipo de cambio decidía con su
// propia regla y no coincidía con la de «Mandar a revisión».
describe("el aviso de la sección de tipo de cambio", () => {
  it("sale cuando la ruta rechazaría: «Totales por partida» en USD sin nada que convertir", () => {
    const e = entradaDeArmado(leer({ modo: "POR_PARTIDA", moneda: "USD", moneda_gastos: "USD", tipo_cambio: null, tipo_cambio_origen: null }));
    expect(avisoDeTipoCambio(e)).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
    expect(motivoParaNoMandarARevision(e)).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
  });

  it("y con gastos en otra moneda, también en «Un solo total»", () => {
    const e = entradaDeArmado({ ...leer({ tipo_cambio: null, tipo_cambio_origen: null }), monedaGastos: "USD", gastos: [{
      id: "G", codigo: "", descripcion: "Viáticos", cantidad: 1, costo: 100, costoCatalogo: null,
      utilidadPct: 0, monedaCosto: null, destinoPartidaId: "",
    }] });
    expect(avisoDeTipoCambio(e)).toBe(MOTIVO_FALTA_TIPO_CAMBIO);
  });

  it("no sale con todo en una moneda, ni con tipo de cambio", () => {
    expect(avisoDeTipoCambio(entradaDeArmado(leer({ tipo_cambio: null, tipo_cambio_origen: null })))).toBeNull();
    expect(avisoDeTipoCambio(entradaDeArmado(leer({ modo: "POR_PARTIDA", moneda: "USD" })))).toBeNull();
  });

  it("dice qué falta, sin hablar solo de conceptos", () => {
    expect(MOTIVO_FALTA_TIPO_CAMBIO).toBe(
      "Falta el tipo de cambio: hay partidas en USD o importes que convertir entre MXN y USD, y así " +
        "no se puede mandar a revisión. Captúralo o trae el FIX de Banxico.",
    );
  });
});
