/**
 * CASO DORADO · la 078-2025-5: dólares y pesos en la misma cotización.
 *
 * Hecha a mano. El Excel de la v4 se siguió editando después y trae las
 * cifras de la v5 —columnas AB a AF, renglones 8-12 (USD) y 33-39 (MXN) de la
 * hoja COTIZACIÓN—; el resultado se compara contra el PDF de la v5. Los dos
 * viven fuera del repositorio (`Downloads/casos-dorados/`).
 *
 * Cubre lo que la 280 y la 249 no: una tabla por moneda con varias partidas
 * cada una, servicios cotizados en dólares que cierran en pesos, y una partida
 * con asesoría 0 escrita junto a otras que heredan el 10 %.
 */
import type { EntradaCotizacion } from "@/src/lib/cotizador";

export const ENTRADA_078: EntradaCotizacion = {
  modo: "POR_PARTIDA",
  // Los Términos dicen «Moneda Nacional»: es la moneda de la cotización.
  moneda: "MXN",
  // V3 = 20, rótulo «MXN / USD». No es el FIX de ese día: es un tipo pactado.
  tipoCambio: { valor: 20, origen: "PREFERENTE", motivo: "Tipo del Excel de la cotización (celda V3)" },
  // Las columnas «USD + 10%» y «MXN + 10%».
  asesoriaPct: 10,
  partidas: [
    {
      id: "P1", orden: 1, titulo: "Celdas de media tensión", cantidad: 1, unidad: "Lote", moneda: "USD",
      // X8 = LOOKUP(...) * T8, sin utilidad. AB8 = X8: la única sin el 10 %.
      conceptos: [{ codigo: "COSTO_DISPONIBLE 1", cantidad: 1, costo: 213503, monedaCosto: "USD" }],
      asesoriaPct: 0,
    },
    {
      id: "P2", orden: 2, titulo: "Cargador y banco de baterías", cantidad: 1, unidad: "Lote", moneda: "USD",
      // X10 = LOOKUP(...) * T10 * X3 = 27,024 → costo 22,520 con 20 %. AB10 = X10 * 1.1.
      conceptos: [{ codigo: "COSTO_DISPONIBLE 3", cantidad: 1, costo: 22520, utilidadPct: 20, monedaCosto: "USD" }],
    },
    {
      id: "P3", orden: 3, titulo: "Servicios especializados de las celdas", cantidad: 1, unidad: "Lote", moneda: "MXN",
      // X9 = 48,000 USD (costo 40,000 con 20 %); Z18 = X9 * V3 lo pasa a pesos.
      conceptos: [{ codigo: "COSTO_DISPONIBLE 2", cantidad: 1, costo: 40000, utilidadPct: 20, monedaCosto: "USD" }],
    },
    {
      id: "P4", orden: 4, titulo: "Servicios especializados del cargador", cantidad: 1, unidad: "Lote", moneda: "MXN",
      // X11 = 9,600 USD (costo 8,000 con 20 %); Z19 = X11 * V3.
      conceptos: [{ codigo: "COSTO_DISPONIBLE 4", cantidad: 1, costo: 8000, utilidadPct: 20, monedaCosto: "USD" }],
    },
    {
      id: "P5", orden: 5, titulo: "Ingeniería y construcción del cuarto eléctrico", cantidad: 1, unidad: "Lote", moneda: "MXN",
      // Z37 = Z20 * 0.9 y Z38 = Z21 * 0.9: el × 0.9 va en la celda del
      // costo, así que se captura como costo negociado (el catálogo decía
      // 360,000 y 1,500,000). Como ajuste no se puede: el ajuste no lleva
      // asesoría y daría otro número.
      conceptos: [
        { codigo: "IN001", cantidad: 1, costo: 360000 * 0.9, monedaCosto: "MXN" },
        { codigo: "COSTO_DISPONIBLE 5", cantidad: 1, costo: 1500000 * 0.9, utilidadPct: 20, monedaCosto: "MXN" },
      ],
    },
  ],
};

/** Lo que dice el PDF de la v5: dos tablas, una por moneda. */
export const PDF_078 = {
  /** `[id, precio unitario, importe]`. */
  partidas: [
    ["P1", 213503, 213503],
    ["P2", 29726.4, 29726.4],
    ["P3", 1056000, 1056000],
    ["P4", 211200, 211200],
    ["P5", 2138400, 2138400],
  ] as const,
  bloques: [
    {
      moneda: "USD", partidas: ["P1", "P2"], subtotal: 243229.4, iva: 38916.7, total: 282146.1,
      letra: "DOSCIENTOS OCHENTA Y DOS MIL CIENTO CUARENTA Y SEIS DÓLARES AMERICANOS 10/100 USD",
    },
    {
      moneda: "MXN", partidas: ["P3", "P4", "P5"], subtotal: 3405600, iva: 544896, total: 3950496,
      letra: "TRES MILLONES NOVECIENTOS CINCUENTA MIL CUATROCIENTOS NOVENTA Y SEIS PESOS 00/100 M.N.",
    },
  ],
  /** AD8 y AD35 del Excel: la suma de cada moneda antes del 10 %. */
  costoAntesDeAsesoria: { USD: 240527, MXN: 3096000 },
};

/** Lo que el ERP viejo tiene en `Hist_Montos` (fila 509): solo los dólares. Faltan los pesos. */
export const HIST_MONTOS_078 = { USD: 282146.1, MXN: null };
