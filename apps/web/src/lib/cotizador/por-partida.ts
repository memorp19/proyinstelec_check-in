import { alternativaMayor, faltaTipoCambio, redondear } from "./calculo";
import type { BloqueDeTotales, EntradaCotizacion, Moneda, ResultadoCotizacion } from "./tipos";

/**
 * Lo que «Totales por partida» todavía no deja hacer, y por qué.
 *
 * Mientras no exista el documento por partida (PR B), una cotización en ese
 * modo se arma y se guarda, pero no se ve ni se manda a revisión: el
 * documento de «Un solo total» imprimiría un solo total sumando pesos con
 * dólares, o alternativas entre sí. Vive aquí, sin base, porque lo dicen igual
 * la pantalla y el servidor; el PR B quita `MOTIVO_SIN_DOCUMENTO_POR_PARTIDA`.
 */
export const MOTIVO_SIN_DOCUMENTO_POR_PARTIDA =
  "El documento de «Totales por partida» todavía no está: esta cotización se arma y se guarda, " +
  "pero no se puede ver ni mandar a revisión. Para enviarla ya, cámbiala a «Un solo total».";

export const MOTIVO_FALTA_TIPO_CAMBIO =
  "Falta el tipo de cambio: hay partidas en USD o importes que convertir entre MXN y USD, y así " +
  "no se puede mandar a revisión. Captúralo o trae el FIX de Banxico.";

export const MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA =
  "Sin tipo de cambio no se sabe cuál alternativa cuenta.";

export const AVISO_VISTA_PREVIA_POR_PARTIDA =
  "Modo por partida: la vista previa por moneda llega en la siguiente entrega; " +
  "esta cotización todavía no se puede mandar.";

/**
 * Lo que la vista previa dice en lugar del total único, o `null` si lo enseña.
 *
 * En «Totales por partida» el total suelto es solo el bloque que cuenta: a la
 * vista del cliente parecería el total de todo, y no lo es. El PR B trae la
 * vista previa por moneda y quita esto.
 */
export function avisoDeVistaPrevia(resultado: Pick<ResultadoCotizacion, "modo">): string | null {
  return resultado.modo === "POR_PARTIDA" ? AVISO_VISTA_PREVIA_POR_PARTIDA : null;
}

/**
 * La alternativa que cuenta en el monto, para marcarla en pantalla; `null` si
 * no son alternativas o si no se puede elegir. Sin tipo de cambio y con
 * alternativas en monedas distintas no hay cómo saber cuál es la mayor, y
 * marcar una sería inventarlo.
 */
export function alternativaQueCuenta(
  resultado: Pick<ResultadoCotizacion, "alternativas" | "bloques">,
  tipoCambio: number | null | undefined,
): BloqueDeTotales | null {
  if (!resultado.alternativas || !resultado.bloques?.length) return null;
  return alternativaMayor(resultado.bloques, tipoCambio ?? null);
}

/** Una cifra que la pantalla enseña como total, fuera de la tabla de totales. */
export interface TotalVisible {
  etiqueta: string;
  moneda: Moneda;
  total: number;
  /** La asesoría de las mismas partidas. */
  asesoria: number;
}

/**
 * Lo que la cabecera, la tarjeta de la vista previa y «Asesoría repartida»
 * enseñan como total.
 *
 * En «Un solo total», el de siempre. En «Totales por partida» el total suelto
 * es solo el bloque principal, y enseñarlo solo haría creer que es el de todo:
 * va uno por moneda, o con alternativas solo la que cuenta. Si no se puede
 * saber cuál cuenta, ninguno (`MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA`).
 */
export function totalesVisibles(
  resultado: Pick<ResultadoCotizacion, "modo" | "alternativas" | "bloques" | "moneda" | "total" | "asesoria" | "partidas">,
  tipoCambio: number | null | undefined,
): TotalVisible[] {
  if (resultado.modo !== "POR_PARTIDA" || !resultado.bloques?.length) {
    return [{ etiqueta: `Total ${resultado.moneda}`, moneda: resultado.moneda, total: resultado.total, asesoria: resultado.asesoria }];
  }
  const asesoriaDe = (b: BloqueDeTotales) =>
    redondear(resultado.partidas.filter((p) => b.partidas.includes(p.id)).reduce((s, p) => s + p.asesoria, 0));
  if (resultado.alternativas) {
    const cuenta = alternativaQueCuenta(resultado, tipoCambio);
    return cuenta
      ? [{ etiqueta: `Cuenta ${cuenta.moneda}`, moneda: cuenta.moneda, total: cuenta.total, asesoria: asesoriaDe(cuenta) }]
      : [];
  }
  return resultado.bloques.map((b) => ({
    etiqueta: `Total ${b.moneda}`,
    moneda: b.moneda,
    total: b.total,
    asesoria: asesoriaDe(b),
  }));
}

/** Por qué «Ver cotización» no se puede, o `null`. */
export function motivoParaNoVerDocumento(entrada: EntradaCotizacion): string | null {
  return entrada.modo === "POR_PARTIDA" ? MOTIVO_SIN_DOCUMENTO_POR_PARTIDA : null;
}

/**
 * El aviso de la sección de tipo de cambio, o `null`. Es la misma regla que
 * aplica el servidor (`faltaTipoCambio`): la pantalla no puede callarse en un
 * caso que la ruta rechaza, ni avisar de uno que deja pasar.
 */
export function avisoDeTipoCambio(entrada: EntradaCotizacion): string | null {
  return faltaTipoCambio(entrada) ? MOTIVO_FALTA_TIPO_CAMBIO : null;
}

/**
 * Por qué «Mandar a revisión» no se puede, o `null`.
 *
 * El tipo de cambio va primero: es lo que quien cotiza puede arreglar hoy, y
 * es la regla que se queda cuando llegue el documento por partida. Sin él,
 * tampoco hay cómo decidir cuál de dos alternativas en monedas distintas es
 * la mayor (decisión del 29 dic).
 */
export function motivoParaNoMandarARevision(entrada: EntradaCotizacion): string | null {
  if (faltaTipoCambio(entrada)) return MOTIVO_FALTA_TIPO_CAMBIO;
  return motivoParaNoVerDocumento(entrada);
}
