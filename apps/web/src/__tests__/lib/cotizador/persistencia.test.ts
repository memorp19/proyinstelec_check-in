import { describe, it, expect } from "vitest";
import {
  calcularCotizacion,
  congelar,
  copiarAVersion,
  dec,
  decimalesDe,
  cabeEnEscala,
  montoOpcionalParaGuardar,
  montoParaGuardar,
  MontoFueraDeEscala,
  entradaDesdeFilas,
  ESCALA_MONTO,
  importeEnLetra,
  montoDeCongelado,
  type EntradaCotizacion,
  type ResultadoCotizacion,
  type ServicioCatalogo,
  type FilaArmado,
  type FilaConcepto,
  type FilaGasto,
  type FilaPartida,
} from "@/src/lib/cotizador";
import { ENTRADA_068, PDF_068 } from "./casos/068";

/** El armado como lo devuelve Postgres: los `numeric`, en texto. */
const armado = (sobre: Partial<FilaArmado> = {}): FilaArmado => ({
  numero: 9068, anio: 2099, version: 0,
  moneda: "MXN", moneda_gastos: "MXN", reparto_gastos: "IGUAL",
  asesoria_pct: "10.00", iva_pct: "16.00",
  tipo_cambio: null, tipo_cambio_origen: null, tipo_cambio_motivo: null,
  ...sobre,
});

const partida = (sobre: Partial<FilaPartida> = {}): FilaPartida => ({
  id: "P1", orden: 1, titulo: "Partida", descripcion: null,
  cantidad: "1.0000", unidad: "servicio", ajuste: "0.00",
  precio_unitario_final: null, recibe_gastos_generales: true, gasto_manual: null,
  ...sobre,
});

const concepto = (sobre: Partial<FilaConcepto> = {}): FilaConcepto => ({
  id: "C1", partida_id: "P1", codigo: "SP001", descripcion_libre: null,
  cantidad: "1.0000", unidad: null, costo: "2000.00", costo_catalogo: "2000.00",
  utilidad_pct: "0.00",
  moneda_costo: null, horas_por_dia: null, dias_por_semana: null,
  ingenieros: null, semanas: null, tarifa_hora: null, nodos: null,
  base_nodos: null, orden: 1,
  ...sobre,
});

const gasto = (sobre: Partial<FilaGasto> = {}): FilaGasto => ({
  id: "G1", codigo: "COSTO_AYUDANTE", descripcion_libre: null,
  cantidad: "1.0000", costo: "2500.00", costo_catalogo: "2500.00", utilidad_pct: "0.00",
  moneda_costo: null, destino_partida_id: null, orden: 1,
  ...sobre,
});

/**
 * Un número tal como lo devuelve Postgres desde `numeric(18,6)`: con sus seis
 * decimales y en texto.
 *
 * Importa que la prueba escriba **como escribe la columna** y no mejor. La
 * versión anterior de este archivo formateaba con cuatro decimales mientras la
 * columna guardaba dos, así que el redondeo que movía el total de la 068 no
 * aparecía aquí: solo salía al correr contra la base.
 */
const comoLaColumna = (n: number) => n.toFixed(ESCALA_MONTO);

describe("dec", () => {
  it("convierte el texto que devuelve Postgres", () => {
    expect(dec("1046113.00")).toBe(1046113);
    expect(dec("5343.77")).toBe(5343.77);
    expect(dec(18)).toBe(18);
  });

  // Importa la diferencia: un costo sin capturar no es un costo de cero, y
  // tratarlo como cero cotizaría gratis un concepto que nadie valuó.
  it("lo que no hay queda en undefined, no en cero", () => {
    expect(dec(null)).toBeUndefined();
    expect(dec("")).toBeUndefined();
    expect(dec("lo que sea")).toBeUndefined();
    expect(dec("0")).toBe(0);
  });
});

describe("entradaDesdeFilas", () => {
  it("arma la entrada con lo que trae el renglón del armado", () => {
    const e = entradaDesdeFilas({
      armado: armado({
        moneda: "USD", moneda_gastos: "MXN", reparto_gastos: "PROPORCIONAL",
        asesoria_pct: "7.50", iva_pct: "8.00",
        tipo_cambio: "18.5000", tipo_cambio_origen: "PREFERENTE", tipo_cambio_motivo: "Tipo pactado",
      }),
      partidas: [partida()],
      conceptos: [concepto()],
      gastos: [],
    });
    expect(e.moneda).toBe("USD");
    expect(e.monedaGastos).toBe("MXN");
    expect(e.reparto).toBe("PROPORCIONAL");
    expect(e.asesoriaPct).toBe(7.5);
    expect(e.ivaPct).toBe(8);
    expect(e.tipoCambio).toEqual({ valor: 18.5, origen: "PREFERENTE", motivo: "Tipo pactado" });
  });

  it("sin tipo de cambio guardado, la entrada no lo lleva", () => {
    const e = entradaDesdeFilas({ armado: armado(), partidas: [partida()], conceptos: [concepto()], gastos: [] });
    expect(e.tipoCambio).toBeUndefined();
  });

  // El documento depende del orden y un SELECT sin ORDER BY no promete nada.
  it("ordena partidas y conceptos por su columna de orden", () => {
    const e = entradaDesdeFilas({
      armado: armado(),
      partidas: [partida({ id: "B", orden: 2 }), partida({ id: "A", orden: 1 })],
      conceptos: [
        concepto({ id: "c2", partida_id: "A", orden: 2, codigo: "SP002" }),
        concepto({ id: "c1", partida_id: "A", orden: 1, codigo: "SP001" }),
      ],
      gastos: [gasto({ id: "g2", orden: 2 }), gasto({ id: "g1", orden: 1 })],
    });
    expect(e.partidas.map((p) => p.id)).toEqual(["A", "B"]);
    expect(e.partidas[0].conceptos.map((c) => c.codigo)).toEqual(["SP001", "SP002"]);
    expect(e.gastos!.map((g) => g.id)).toEqual(["g1", "g2"]);
  });

  it("un gasto sin partida destino es general; con ella, va entero a esa partida", () => {
    const e = entradaDesdeFilas({
      armado: armado(),
      partidas: [partida()],
      conceptos: [concepto()],
      gastos: [gasto({ id: "g1" }), gasto({ id: "g2", destino_partida_id: "P1" })],
    });
    expect(e.gastos![0].destino).toBeUndefined();
    expect(e.gastos![1].destino).toEqual({ partida: "P1" });
  });

  it("la columna de gastos generales solo viaja cuando es la excepción", () => {
    const filas = { armado: armado(), conceptos: [concepto()], gastos: [] };
    expect(entradaDesdeFilas({ ...filas, partidas: [partida()] }).partidas[0].recibeGastosGenerales)
      .toBeUndefined();
    expect(
      entradaDesdeFilas({ ...filas, partidas: [partida({ recibe_gastos_generales: false })] })
        .partidas[0].recibeGastosGenerales,
    ).toBe(false);
  });

  it("el esfuerzo viaja completo o no viaja", () => {
    const base = { armado: armado(), partidas: [partida()], gastos: [] };
    const completo = concepto({
      codigo: "AR001", horas_por_dia: 8, dias_por_semana: 5, ingenieros: 2,
      semanas: 10, tarifa_hora: "12.00", nodos: 14, base_nodos: 10,
    });
    expect(entradaDesdeFilas({ ...base, conceptos: [completo] }).partidas[0].conceptos[0].esfuerzo)
      .toEqual({ horasPorDia: 8, diasPorSemana: 5, ingenieros: 2, semanas: 10, tarifaHora: 12, nodos: 14, baseNodos: 10 });

    // A medias no: el motor pide los parámetros completos justamente para no
    // inventar la mitad de un número.
    const aMedias = concepto({ ...completo, tarifa_hora: null });
    expect(entradaDesdeFilas({ ...base, conceptos: [aMedias] }).partidas[0].conceptos[0].esfuerzo)
      .toBeUndefined();
  });

  it("los nodos base de la configuración entran cuando se pasan", () => {
    const e = entradaDesdeFilas({
      armado: armado(), partidas: [partida()], conceptos: [concepto()], gastos: [],
      baseNodosPorOmision: 10,
    });
    expect(e.baseNodosPorOmision).toBe(10);
  });
});

/** La 068, escrita como la escribe la base: `numeric(18,6)` en texto. */
function filas068() {
  return {
    armado: armado({
      moneda: "MXN", moneda_gastos: "MXN", reparto_gastos: "IGUAL",
      asesoria_pct: "5.00", iva_pct: "16.00",
      tipo_cambio: "18.0000", tipo_cambio_origen: "PREFERENTE",
      tipo_cambio_motivo: "Tipo pactado con el cliente (celda T3)",
    }),
    partidas: ENTRADA_068.partidas.map((p) =>
      partida({
        id: p.id,
        orden: p.orden!,
        titulo: p.titulo!,
        cantidad: String(p.cantidad),
        unidad: p.unidad ?? null,
        ajuste: comoLaColumna(p.ajuste ?? 0),
        recibe_gastos_generales: p.recibeGastosGenerales !== false,
      }),
    ),
    conceptos: ENTRADA_068.partidas.flatMap((p) =>
      p.conceptos.map((c, i) =>
        concepto({
          id: `${p.id}-${i}`,
          partida_id: p.id,
          codigo: c.codigo!,
          cantidad: String(c.cantidad),
          costo: comoLaColumna(c.costo ?? 0),
          costo_catalogo: comoLaColumna(c.costo ?? 0),
          utilidad_pct: comoLaColumna(c.utilidadPct ?? 0),
          moneda_costo: c.monedaCosto ?? null,
          orden: i + 1,
        }),
      ),
    ),
    gastos: (ENTRADA_068.gastos ?? []).map((g, i) =>
      gasto({
        id: `G${i}`,
        codigo: g.codigo!,
        cantidad: String(g.cantidad),
        costo: comoLaColumna(g.costo),
        costo_catalogo: comoLaColumna(g.costo),
        destino_partida_id:
          g.destino && g.destino !== "GENERAL" ? g.destino.partida : null,
        orden: i + 1,
      }),
    ),
  };
}

/**
 * La prueba que de verdad importa: lo que se guarda tiene que volver a producir
 * el mismo PDF. Es la misma que corre `scripts/prueba-068.ts` contra la base;
 * aquí se hace con las filas en memoria, sin conexión.
 */
describe("ida y vuelta de la 068", () => {
  const r = calcularCotizacion(entradaDesdeFilas(filas068()));

  it("las once partidas salen con el precio unitario del PDF", () => {
    expect(r.partidas.map((p) => p.id)).toEqual(PDF_068.partidas.map(([id]) => id));
    for (const [id, unitario, importe] of PDF_068.partidas) {
      const p = r.partidas.find((x) => x.id === id)!;
      expect([id, p.precioUnitario, p.importe]).toEqual([id, unitario, importe]);
    }
  });

  it("subtotal, IVA y total cuadran al centavo", () => {
    expect([r.subtotal, r.iva, r.total]).toEqual([PDF_068.subtotal, PDF_068.iva, PDF_068.total]);
  });
});

describe("congelar", () => {
  const entrada = ENTRADA_068;
  const resultado = calcularCotizacion(entrada);
  const c = congelar(
    { numero: 9068, anio: 2099, version: 0 },
    entrada,
    resultado,
    importeEnLetra(resultado.total),
    "eduardo@proyinstelec.mx",
  );

  // Los cuatro sueltos se repiten fuera del jsonb para poder consultarlos sin
  // abrirlo; tienen que ser los mismos, no una copia que se pueda desfasar.
  it("los totales sueltos son los del resultado", () => {
    expect([c.subtotal, c.iva, c.total]).toEqual([resultado.subtotal, resultado.iva, resultado.total]);
    expect(c.moneda).toBe("MXN");
    expect(c.letra).toBe(PDF_068.letra);
  });

  /**
   * Se guarda el resultado completo y no solo los totales: el PDF enseña cada
   * partida con su precio unitario, y reimprimirlo recalculando daría otros
   * números en cuanto el catálogo se mueva.
   */
  it("guarda el resultado completo y los parámetros con que se calculó", () => {
    expect(c.resultado.partidas).toHaveLength(11);
    expect(c.parametros.asesoriaPct).toBe(5);
    expect(c.parametros.tipoCambio?.valor).toBe(18);
  });

  it("sobrevive a un viaje por jsonb sin perder un centavo", () => {
    const vuelta = JSON.parse(JSON.stringify(c)) as typeof c;
    expect(vuelta.resultado.subtotal).toBe(PDF_068.subtotal);
    expect(vuelta.resultado.partidas.map((p) => p.precioUnitario))
      .toEqual(PDF_068.partidas.map(([, unitario]) => unitario));
  });
});

// ── La versión siguiente (decisión 7) ────────────────────────────────────────

describe("copiarAVersion", () => {
  const catalogo: ServicioCatalogo[] = [
    { codigo: "SP001", descripcion: "a", unidad: "servicio", costo: 2000, moneda: "MXN", tipo: "SERVICIO", activo: true },
    { codigo: "COSTO_AYUDANTE", descripcion: "b", unidad: "servicio", costo: 2500, moneda: "MXN", tipo: "GASTO", activo: true },
  ];
  const filas = {
    armado: armado(),
    partidas: [partida({ id: "vieja-1" }), partida({ id: "vieja-2", orden: 2 })],
    conceptos: [concepto({ id: "c-1", partida_id: "vieja-1" })],
    gastos: [gasto({ id: "g-1", destino_partida_id: "vieja-2" })],
  };

  let n = 0;
  const copia = copiarAVersion(filas, catalogo, () => `nuevo-${++n}`);

  /**
   * Los ids son la llave de las partidas de ESA versión: conservarlos haría
   * que un gasto de la v1 apuntara a la partida de la v0.
   */
  it("renueva los ids y religa lo que apuntaba a ellos", () => {
    expect(copia.partidas.map((p) => p.id)).toEqual(["nuevo-1", "nuevo-2"]);
    expect(copia.conceptos[0].partida_id).toBe("nuevo-1");
    expect(copia.gastos[0].destino_partida_id).toBe("nuevo-2");
    // Y no se queda ningún id viejo suelto.
    expect(JSON.stringify(copia)).not.toContain("vieja-");
  });

  it("copia los costos tal cual: la versión nueva arranca siendo la anterior", () => {
    expect(copia.conceptos[0].costo).toBe("2000.00");
    expect(copia.gastos[0].costo).toBe("2500.00");
    expect(copia.avisos).toEqual([]);
  });

  it("si el catálogo se movió, lo dice y NO reprecia", () => {
    const movido = catalogo.map((c) => (c.codigo === "SP001" ? { ...c, costo: 2400 } : c));
    const r = copiarAVersion(filas, movido, () => `x-${++n}`);
    expect(r.conceptos[0].costo).toBe("2000.00");
    expect(r.avisos).toHaveLength(1);
    expect(r.avisos[0]).toContain("2400");
    expect(r.avisos[0]).toContain("decisión tuya");
  });

  it("un código que ya no está también se avisa", () => {
    const r = copiarAVersion(filas, [catalogo[1]], () => `y-${++n}`);
    expect(r.avisos[0]).toContain("SP001");
    expect(r.avisos[0]).toContain("ya no está");
  });
});

/**
 * El modo de fallo real de un campo nuevo dentro de un jsonb guardado.
 *
 * `costoNeto` y `utilidadConceptos` se agregaron al `resultado` después de que
 * ya había versiones congeladas. Las de antes **no los traen**, y eso no puede
 * impedir leerlas: el PDF que el cliente recibió se reimprime desde ahí.
 *
 * Son opcionales en el tipo justamente para que esto se note al compilar en
 * vez de salir como un `NaN` en una pantalla.
 */
describe("congelado viejo, sin costoNeto", () => {
  /** Un resultado como los que quedaron guardados antes del cambio. */
  const comoAntes = () => {
    const r = calcularCotizacion(ENTRADA_068);
    const { costoNeto: _n, utilidadConceptos: _u, ...resto } = r;
    return {
      ...resto,
      partidas: r.partidas.map(({ costoNeto: _pn, utilidadConceptos: _pu, ...p }) => ({
        ...p,
        conceptos: p.conceptos.map(({ importeNeto: _cn, ...c }) => c),
      })),
    } as ResultadoCotizacion;
  };

  it("se sigue leyendo: los totales y las partidas están completos", () => {
    const vuelta = JSON.parse(JSON.stringify(comoAntes())) as ResultadoCotizacion;
    expect(vuelta.subtotal).toBe(PDF_068.subtotal);
    expect(vuelta.total).toBe(PDF_068.total);
    expect(vuelta.partidas).toHaveLength(11);
    expect(vuelta.costoTotal).toBeGreaterThan(0);
  });

  /** Lo que el panel consulta para decidir si pinta margen o el aviso. */
  it("costoNeto llega indefinido, no cero ni NaN", () => {
    const vuelta = JSON.parse(JSON.stringify(comoAntes())) as ResultadoCotizacion;
    expect(vuelta.costoNeto).toBeUndefined();
    expect(vuelta.utilidadConceptos).toBeUndefined();
    expect(vuelta.partidas[0].costoNeto).toBeUndefined();
  });

  it("se puede congelar y volver a leer sin perder un centavo", () => {
    const resultado = comoAntes();
    const c = congelar(
      { numero: 9068, anio: 2099, version: 0 },
      ENTRADA_068,
      resultado,
      importeEnLetra(resultado.total),
      "quien sea",
    );
    const vuelta = JSON.parse(JSON.stringify(c)) as typeof c;
    expect(vuelta.subtotal).toBe(PDF_068.subtotal);
    expect(vuelta.resultado.costoNeto).toBeUndefined();
    expect(montoDeCongelado(vuelta).montoMxn).toBe(PDF_068.total);
  });
});

describe("montoDeCongelado", () => {
  /** Una partida de un concepto, sin utilidad: su importe es su costo. */
  const p = (id: string, costo: number, moneda?: "MXN" | "USD") => ({
    id,
    cantidad: 1,
    conceptos: [{ codigo: id, cantidad: 1, costo }],
    ...(moneda ? { moneda } : {}),
  });
  const congelado = (entrada: EntradaCotizacion) =>
    congelar({ numero: 1, anio: 2026, version: 0 }, entrada, calcularCotizacion(entrada), "LETRA", "quien sea");
  const TC = { valor: 20, origen: "BANXICO" as const };

  // Dos columnas independientes: sumarlas exigiría inventar un tipo de cambio.
  it("un solo total: llena la columna de su moneda y deja la otra en null", () => {
    expect(montoDeCongelado(congelado({ moneda: "MXN", partidas: [p("A", 1000)] }))).toEqual({
      montoMxn: 1160, montoUsd: null, origenMonto: "COTIZADOR",
    });
    expect(montoDeCongelado(congelado({ moneda: "USD", partidas: [p("A", 1000)] }))).toEqual({
      montoMxn: null, montoUsd: 1160, origenMonto: "COTIZADOR",
    });
  });

  it("por partida en dos monedas: las dos columnas a la vez (la 078)", () => {
    const e: EntradaCotizacion = {
      modo: "POR_PARTIDA", moneda: "MXN", tipoCambio: TC, partidas: [p("M", 1000), p("U", 100, "USD")],
    };
    expect(montoDeCongelado(congelado(e))).toEqual({ montoMxn: 1160, montoUsd: 116, origenMonto: "COTIZADOR" });
  });

  it("con alternativas, solo la mayor, aunque sea de otra moneda", () => {
    const e: EntradaCotizacion = {
      modo: "POR_PARTIDA", alternativas: true, moneda: "MXN", tipoCambio: TC,
      partidas: [p("M", 1000), p("U", 100, "USD")],
    };
    // 100 USD a 20 son 2,000 MXN: más que los 1,000.
    expect(montoDeCongelado(congelado(e))).toEqual({ montoMxn: null, montoUsd: 116, origenMonto: "COTIZADOR" });
  });

  // Lo congelado antes de que existiera `montos` sigue dando su monto.
  it("un congelado sin montos cae a la moneda y el total sueltos", () => {
    const c = congelado({ moneda: "USD", partidas: [p("A", 1000)] });
    delete (c.resultado as { montos?: unknown }).montos;
    expect(montoDeCongelado(c)).toEqual({ montoMxn: null, montoUsd: 1160, origenMonto: "COTIZADOR" });
  });
});

// ── La precisión de las entradas ─────────────────────────────────────────────

/**
 * La regla: lo que ENTRA al motor se guarda completo, lo que SALE se redondea
 * a dos. Un costo de catálogo no es dinero todavía — es el dato con el que se
 * calcula el dinero — y recortarlo mueve el resultado.
 */
describe("decimalesDe", () => {
  it("cuenta los decimales que el valor tiene de verdad", () => {
    expect(decimalesDe("2671.885")).toBe(3);
    expect(decimalesDe(2671.885)).toBe(3);
    expect(decimalesDe("2000")).toBe(0);
    expect(decimalesDe("0.000001")).toBe(6);
  });

  // Los ceros de la derecha no son decimales: `2.50` cabe donde quepa `2.5`.
  it("no cuenta los ceros de relleno", () => {
    expect(decimalesDe("2671.880000")).toBe(2);
    expect(decimalesDe("2000.00")).toBe(0);
  });

  it("entiende la notación científica, que es como JS escribe lo pequeño", () => {
    expect(decimalesDe(1e-7)).toBe(7);
    expect(decimalesDe("1.5e-3")).toBe(4);
    expect(decimalesDe(1.5e3)).toBe(0);
  });

  it("lo que no es un número no inventa decimales", () => {
    expect(decimalesDe("por definir")).toBe(0);
  });
});

describe("cabeEnEscala", () => {
  it("2,671.885 cabe en seis decimales y no cabría en dos", () => {
    expect(cabeEnEscala(2671.885)).toBe(true);
    expect(cabeEnEscala(2671.885, 2)).toBe(false);
  });

  it("el límite es exacto", () => {
    expect(cabeEnEscala("1.123456")).toBe(true);
    expect(cabeEnEscala("1.1234567")).toBe(false);
  });
});

/**
 * La prueba que faltaba cuando esto falló: las entradas de la 068 escritas como
 * las escribe la columna y leídas de vuelta, decimal por decimal.
 */
describe("ida y vuelta sin perder decimales", () => {
  it("un costo de tres decimales vuelve igual", () => {
    const e = entradaDesdeFilas({
      armado: armado(),
      partidas: [partida()],
      conceptos: [concepto({ costo: comoLaColumna(2671.885), costo_catalogo: comoLaColumna(2671.885) })],
      gastos: [],
    });
    expect(e.partidas[0].conceptos[0].costo).toBe(2671.885);
  });

  it("ninguna entrada de la 068 pierde un decimal al pasar por las filas", () => {
    const vuelta = entradaDesdeFilas(filas068());
    const original = ENTRADA_068;

    for (const [i, p] of original.partidas.entries()) {
      const pv = vuelta.partidas[i];
      expect([p.id, pv.cantidad]).toEqual([p.id, p.cantidad]);
      expect([p.id, pv.ajuste ?? 0]).toEqual([p.id, p.ajuste ?? 0]);
      for (const [j, c] of p.conceptos.entries()) {
        expect([p.id, c.codigo, pv.conceptos[j].costo]).toEqual([p.id, c.codigo, c.costo]);
        expect([p.id, c.codigo, pv.conceptos[j].cantidad]).toEqual([p.id, c.codigo, c.cantidad]);
      }
    }
    for (const [i, g] of (original.gastos ?? []).entries()) {
      expect([g.codigo, vuelta.gastos![i].costo]).toEqual([g.codigo, g.costo]);
    }

    // Y el que lo destapó, por su nombre.
    const p2 = vuelta.partidas.find((p) => p.id === "P2")!;
    expect(p2.conceptos[1].costo).toBe(2671.885);
  });

  // Era el síntoma: el 2,671.885 recortado a 2,671.89 subía el importe del
  // concepto de 57,712.72 a 57,712.82, y esos diez centavos llegaban al total.
  it("guardado con dos decimales, el total se separa del PDF", () => {
    const recortadas = filas068();
    const r = calcularCotizacion(
      entradaDesdeFilas({
        ...recortadas,
        conceptos: recortadas.conceptos.map((c) => ({ ...c, costo: Number(c.costo).toFixed(2) })),
      }),
    );
    expect(r.total).toBe(1213491.2);
    expect(r.total).not.toBe(PDF_068.total);
  });
});

// ── La única puerta de escritura ─────────────────────────────────────────────

/**
 * Postgres redondea en silencio y un `CHECK` no puede ayudar —no ve el valor
 * antes de que la columna lo recorte—, así que la defensa está del lado de
 * quien escribe. Repartida en tres lugares, tarde o temprano uno se olvida:
 * por eso es una sola función y por eso **lanza** en vez de recortar.
 */
describe("montoParaGuardar", () => {
  it("escribe con la escala exacta de la columna", () => {
    expect(montoParaGuardar(2671.885)).toBe("2671.885000");
    expect(montoParaGuardar(2000)).toBe("2000.000000");
    expect(montoParaGuardar("1.5")).toBe("1.500000");
  });

  it("un valor que no cabe NO se recorta: lanza", () => {
    expect(() => montoParaGuardar(1.1234567, "El costo")).toThrow(MontoFueraDeEscala);
    expect(() => montoParaGuardar(1.1234567, "El costo")).toThrow(/El costo/);
    expect(() => montoParaGuardar(1.1234567)).toThrow(/redondearía sin avisar/);
  });

  it("el límite es exacto", () => {
    expect(montoParaGuardar(1.123456)).toBe("1.123456");
    expect(() => montoParaGuardar(1.1234561)).toThrow(MontoFueraDeEscala);
  });

  it("lo que no es número tampoco pasa", () => {
    expect(() => montoParaGuardar("por definir")).toThrow(MontoFueraDeEscala);
    expect(() => montoParaGuardar(Infinity)).toThrow(MontoFueraDeEscala);
  });

  // Un costo sin capturar no es un costo de cero.
  it("la versión opcional respeta el vacío", () => {
    expect(montoOpcionalParaGuardar(null)).toBeNull();
    expect(montoOpcionalParaGuardar(undefined)).toBeNull();
    expect(montoOpcionalParaGuardar("")).toBeNull();
    expect(montoOpcionalParaGuardar(0)).toBe("0.000000");
  });
});

// ── La copia a la versión siguiente, sin huérfanos ───────────────────────────

describe("copiarAVersion · líneas huérfanas", () => {
  const catalogo: ServicioCatalogo[] = [
    { codigo: "SP001", descripcion: "a", unidad: "servicio", costo: 2000, moneda: "MXN", tipo: "SERVICIO", activo: true },
  ];

  /**
   * El id de la partida vieja existe en la base, así que la llave foránea lo
   * aceptaría y la línea nueva quedaría cobrándose contra otra versión, en
   * silencio. Para un concepto no hay respaldo sensato.
   */
  it("un concepto cuya partida no está se descarta, y lo dice", () => {
    const r = copiarAVersion(
      {
        partidas: [partida({ id: "vieja-1" })],
        conceptos: [
          concepto({ id: "c-1", partida_id: "vieja-1" }),
          concepto({ id: "c-2", partida_id: "DE-OTRA-VERSION", codigo: "SP002" }),
        ],
        gastos: [],
      },
      catalogo,
      (() => {
        let n = 0;
        return () => `n${++n}`;
      })(),
    );

    expect(r.conceptos).toHaveLength(1);
    expect(r.conceptos[0].partida_id).toBe("n1");
    expect(JSON.stringify(r.conceptos)).not.toContain("DE-OTRA-VERSION");
    expect(r.avisos[0]).toContain("SP002");
    expect(r.avisos[0]).toContain("no se copió");
  });

  // El gasto sí tiene respaldo: sin destino vuelve a ser general. Degradar en
  // vez de corromper.
  it("un gasto dirigido a una partida que no está queda general, con aviso", () => {
    const r = copiarAVersion(
      {
        partidas: [partida({ id: "vieja-1" })],
        conceptos: [],
        gastos: [gasto({ id: "g-1", destino_partida_id: "DE-OTRA-VERSION" })],
      },
      catalogo,
      () => "nuevo",
    );
    expect(r.gastos[0].destino_partida_id).toBeNull();
    expect(r.avisos[0]).toContain("se copió como general");
  });

  it("sin huérfanos no hay avisos de más", () => {
    const r = copiarAVersion(
      { partidas: [partida({ id: "v1" })], conceptos: [concepto({ partida_id: "v1" })], gastos: [] },
      catalogo,
      (() => {
        let n = 0;
        return () => `x${++n}`;
      })(),
    );
    expect(r.avisos).toEqual([]);
  });
});
