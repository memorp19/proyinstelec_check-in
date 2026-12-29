import { faltaTipoCambio } from "./calculo";
import type { EntradaCotizacion } from "./tipos";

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
