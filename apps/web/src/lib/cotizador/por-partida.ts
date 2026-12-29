import { alternativaMayor, faltaTipoCambio } from "./calculo";
import type { BloqueDeTotales, EntradaCotizacion, ResultadoCotizacion } from "./tipos";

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
  "Hay partidas en USD y no hay tipo de cambio: así no se puede mandar a revisión. " +
  "Captúralo o trae el FIX de Banxico.";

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

/** Por qué «Ver cotización» no se puede, o `null`. */
export function motivoParaNoVerDocumento(entrada: EntradaCotizacion): string | null {
  return entrada.modo === "POR_PARTIDA" ? MOTIVO_SIN_DOCUMENTO_POR_PARTIDA : null;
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
