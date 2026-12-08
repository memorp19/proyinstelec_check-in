/**
 * El año en curso según el calendario de la empresa: el de la Ciudad de México.
 *
 * El servidor corre en UTC (Vercel). Ahí `new Date().getFullYear()` ya dice
 * 2027 desde las 18:00 del 31 de diciembre en México, y una lista que toma ese
 * año por omisión se abre vacía: la bandeja del revisor, por ejemplo, no manda
 * el año y pasaría seis horas mostrando 2027 sin nada.
 *
 * Vive aparte de `hora-mexico.ts` (que llega con el arreglo de la app de campo)
 * para que las dos ramas no choquen. Cuando estén las dos en `develop`, esto se
 * puede mudar allá.
 */
const ZONA = "America/Mexico_City";

const formatoAnio = new Intl.DateTimeFormat("en-US", { timeZone: ZONA, year: "numeric" });

/**
 * El año en México en ese instante. Se pide a `Intl` y no se resta un desfase
 * fijo: México dejó el horario de verano en 2022, pero la regla es de la zona,
 * no de este código.
 */
export function anioEnMexico(ahora: Date = new Date()): number {
  return Number(formatoAnio.format(ahora));
}
