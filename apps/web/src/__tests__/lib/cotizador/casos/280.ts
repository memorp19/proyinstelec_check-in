/**
 * CASO DORADO · la 280-2026 v0: dos ALTERNATIVAS en pesos, en «Totales por
 * partida».
 *
 * A diferencia de la 068, esta no sale de un Excel: la armó el cotizador del
 * ERP viejo, así que la entrada son sus renglones en el archivo del Histórico
 * —`Cot_Encabezado` (fila 9), `Cot_Partidas` (17-18) y `Cot_Conceptos`
 * (737-741)—, que es exactamente lo que ese cotizador calculó. El PDF y esos
 * renglones viven fuera del repositorio (`Downloads/casos-dorados/`).
 *
 * Es el caso que motivó los totales por partida en el ERP viejo (27 oct): con
 * un bloque por moneda, sus dos opciones —con y sin sensores de voltaje— salían
 * sumadas en un solo total.
 */
import type { EntradaCotizacion } from "@/src/lib/cotizador";

/** Concepto libre con el margen de `Cot_Conceptos` («Margen %» = 15). */
const libre = (costo: number) => ({ codigo: "LIBRE", cantidad: 1, unidad: "pieza", costo, utilidadPct: 15 });

export const ENTRADA_280: EntradaCotizacion = {
  // Cot_Encabezado: Modo = POR_PARTIDA, Moneda = MXN, Moneda gastos = MXN,
  // Reparto gastos = IGUAL, Asesoria % = 0, sin tipo de cambio.
  modo: "POR_PARTIDA",
  // El cliente toma una de las dos: es lo que la marca dice.
  alternativas: true,
  moneda: "MXN",
  monedaGastos: "MXN",
  reparto: "IGUAL",
  asesoriaPct: 0,
  partidas: [
    {
      // 280-2026-0-P01. «Asesoria %» vacía: hereda la del encabezado.
      id: "P1", orden: 1, titulo: "Transferencia automática con sensores de voltaje", cantidad: 1, unidad: "Lote",
      conceptos: [libre(510000), libre(306000)], // C01 y C02
    },
    {
      // 280-2026-0-P02. Ajuste 0.2.
      id: "P2", orden: 2, titulo: "Transferencia automática sin sensores de voltaje", cantidad: 1, unidad: "Lote",
      conceptos: [libre(367420), libre(220452)], // C01 y C02
      ajuste: 0.2,
    },
  ],
  // 280-2026-0-G01: COSTO_PROYINSTELEC, 2 × 15,000, general.
  gastos: [{ codigo: "COSTO_PROYINSTELEC", cantidad: 2, costo: 15000 }],
};

/** Lo que dice el PDF que recibió el cliente: una tabla por alternativa. */
export const PDF_280 = {
  /** `[id, precio unitario, importe]`. */
  partidas: [
    ["P1", 953400, 953400],
    ["P2", 691053, 691053],
  ] as const,
  bloques: [
    {
      subtotal: 953400, iva: 152544, total: 1105944,
      letra: "UN MILLÓN CIENTO CINCO MIL NOVECIENTOS CUARENTA Y CUATRO PESOS 00/100 M.N.",
    },
    {
      subtotal: 691053, iva: 110568.48, total: 801621.48,
      letra: "OCHOCIENTOS UN MIL SEISCIENTOS VEINTIÚN PESOS 48/100 M.N.",
    },
  ],
};

/**
 * Lo que el ERP viejo guardó en `Hist_Montos` (fila 620): **la suma de las dos
 * alternativas**, 1,907,565.48, que nunca va a entrar. Es la cifra que se
 * descarta.
 */
export const HIST_MONTOS_280 = { subtotal: 1644453, iva: 263112.48, total: 1907565.48 };
