/**
 * CASO DORADO · la 249-2026-1: dos partidas complementarias en pesos, cada una
 * con SU asesoría (5 % y 17 %).
 *
 * Hecha a mano. Las entradas salen de su Excel —hoja COTIZACIÓN y pestaña
 * COSTOS— y el resultado se compara contra el PDF que recibió el cliente. Los
 * dos viven fuera del repositorio (`Downloads/casos-dorados/`).
 *
 * No son alternativas: la 1 es el suministro («No incluye maniobras») y la 2,
 * las maniobras. Sin la marca, la regla es una tabla por moneda, así que con
 * este motor sale **una** tabla en pesos aunque el PDF hecho a mano traiga dos.
 * Es lo correcto (decisión del 26 nov) y el total es el mismo.
 */
import type { EntradaCotizacion } from "@/src/lib/cotizador";

/**
 * Los costos de la pestaña COSTOS (columnas O → Q) de ESE archivo.
 *
 * El transformador es `S51 / S47` = 410,000 / 0.95, y la instalación,
 * `Q51 × 0.5` (celda Q55). Se escriben como la fórmula y no como el número
 * cortado que se ve en la celda.
 */
const TRANSFORMADOR = 410000 / 0.95;
const CAT: Record<string, number> = {
  COSTO_DISPONIBLE_004: TRANSFORMADOR,
  COSTO_DISPONIBLE_003: 10000,
  COSTO_DISPONIBLE_008: TRANSFORMADOR * 0.5,
  COSTO_DISPONIBLE_011: 180000,
  SP001: 2000, SP002: 2000, SP003: 2000, SP005: 2000,
  COSTO_PROYINSTELEC: 15000,
  COSTO_HOSPEDAJE: 2000,
  "COSTO_ALIMENTOS CENTRO": 420,
  COSTO_PEAJE: 500,
  COSTO_COMBUSTIBLE_R: 25,
  COSTO_TRANSPORTE_T: 3000,
};

/**
 * Una fila de la partida 1. Todas llevan la utilidad de V3 (1.2): la fórmula
 * es `X8 = SUM(V8:V20) * V3`, que incluye los viáticos.
 */
const fila = (codigo: string, cantidad: number) => ({ codigo, cantidad, costo: CAT[codigo], utilidadPct: 20 });

export const ENTRADA_249: EntradaCotizacion = {
  modo: "POR_PARTIDA",
  moneda: "MXN",
  monedaGastos: "MXN",
  reparto: "IGUAL",
  partidas: [
    {
      id: "P1", orden: 1, titulo: "Suministro de transformador tipo seco", cantidad: 1, unidad: "Servicio",
      // Filas 8-10 y 17-20.
      conceptos: [
        fila("COSTO_DISPONIBLE_004", 1), fila("COSTO_DISPONIBLE_003", 1), fila("COSTO_DISPONIBLE_008", 1),
        fila("SP001", 1), fila("SP002", 1), fila("SP003", 1), fila("SP005", 1),
      ],
      // Z5 = 1.05.
      asesoriaPct: 5,
      // Z8 = ROUNDUP(X8 * Z5, 0): el Excel sube al peso entero. Aquí es el
      // precio final, y el motor deriva el ajuste (+0.18) a la vista.
      precioUnitarioFinal: 918450,
    },
    {
      id: "P2", orden: 2, titulo: "Maniobras para el reemplazo del transformador", cantidad: 1, unidad: "Servicio",
      // Fila 21: X21 = V21 * 1.21 (su propia utilidad).
      conceptos: [{ codigo: "COSTO_DISPONIBLE_011", cantidad: 1, costo: CAT.COSTO_DISPONIBLE_011, utilidadPct: 21 }],
      // Z20 = 1.17.
      asesoriaPct: 17,
    },
  ],
  // Filas 11-16: los viáticos están DENTRO del rango de la partida 1, así que
  // son suyos y no se reparten.
  gastos: [
    { ...fila("COSTO_PROYINSTELEC", 2), destino: { partida: "P1" } },
    { ...fila("COSTO_HOSPEDAJE", 7), destino: { partida: "P1" } },
    { ...fila("COSTO_ALIMENTOS CENTRO", 18), destino: { partida: "P1" } },
    { ...fila("COSTO_PEAJE", 2), destino: { partida: "P1" } },
    { ...fila("COSTO_COMBUSTIBLE_R", 200), destino: { partida: "P1" } },
    { ...fila("COSTO_TRANSPORTE_T", 2), destino: { partida: "P1" } },
  ],
};

/** Lo que dice el PDF hecho a mano: dos tablas, cada una con su total. */
export const PDF_249 = {
  /** `[id, precio unitario, importe]`. */
  partidas: [
    ["P1", 918450, 918450],
    ["P2", 254826, 254826],
  ] as const,
  /** Los dos totales de las tablas hechas a mano, que suman el de la tabla única. */
  totales: [1065402, 295598.16],
};
