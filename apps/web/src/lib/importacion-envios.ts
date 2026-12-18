/**
 * Log Envios del Apps Script → `cotizaciones.fecha_envio`.
 *
 * El importador de 2026 no escribe `fecha_envio`, porque no está en ningún
 * Control. La única fuente es la pestaña Log Envios del Histórico: un renglón
 * por envío al cliente, con fecha, hora, número, versión y cliente. El código
 * del Apps Script de hoy ya no la escribe, así que es una carga de una sola vez.
 *
 * Reglas:
 *
 * - **Se queda el último envío de cada versión.** Es lo que hace el ERP: cada
 *   envío, también un reenvío, vuelve a sellar `fecha_envio`.
 * - **Solo se llena lo vacío.** Una fecha que el ERP ya tiene la puso el ERP
 *   al enviar, y esa manda. Si difiere de la hoja se reporta y no se toca.
 * - **Una versión en PROCESO o REVISION no se marca como enviada.** Para el ERP
 *   todavía no salió; marcarla sería decir dos cosas a la vez. Se reporta.
 * - **El número no trae año.** La hoja dice `PCOTOP-271`, así que el año es el
 *   del día del envío en la Ciudad de México. Si la versión no aparece con ese
 *   año, se reporta; no se prueba con otro.
 * - **Y por eso se comprueba que sea la misma cotización.** La numeración
 *   vuelve a empezar cada año: la 312 de 2025 enviada en enero de 2026 se
 *   leería como la 312 de 2026, que es otra. Si el envío es anterior a la
 *   fecha de solicitud que tiene el ERP, o el cliente no es el mismo, no se
 *   escribe: va a la lista de dudosos para revisarlo a mano. Ya pasó con datos
 *   reales: la 450 y la 451 de Log Envios son de julio, y las de la base eran
 *   otras.
 *
 * **Va después de cualquier `importar:2026 --limpiar`.** Esa recarga borra y
 * vuelve a crear las cotizaciones del año, con `fecha_envio` vacía: las fechas
 * de esta carga se perderían y su bitácora apuntaría a nada.
 */
import { normalizarRazonSocial } from "./clientes";
import { cotPk } from "./cotizaciones";
import type { ConsultaSql } from "./importacion-2026";
import {
  anioEn,
  diaEn,
  enteroDe,
  fechaLegible,
  fechaYHora,
  fraccionDeHora,
  mismoSegundo,
  textoDe,
  valor,
  ZONA_APPS_SCRIPT,
  type Tabla,
} from "./importacion-apps-script";

export const HOJA_LOG_ENVIOS = "Log Envios";
export const COLUMNAS_LOG_ENVIOS = ["Fecha", "Hora", "No. Cotización", "Versión", "Cliente"] as const;

export interface EnvioLegado {
  fila: number;
  numero: number;
  anio: number;
  version: number;
  enviada: Date;
  /** Como lo escribió el Apps Script; puede venir vacío. */
  cliente: string;
}

export interface Ilegible {
  fila: number;
  motivo: string;
}

/**
 * `PCOTOP-271`, o con el año: `PCOTOP-271-2026`.
 *
 * No es `parseFolioCotizacion` a propósito: ese acepta también la versión
 * pegada al folio (`PCOTOP-271-2026-1`). Aquí la versión viene en su propia
 * columna, y un folio que trajera otra sería ambiguo, así que se rechaza.
 */
const FOLIO_SIN_VERSION = /^PCOTOP-(\d{1,4})(?:-(\d{4}))?$/i;

/**
 * `zona` es la del archivo, en la que la hoja guardó la hora. El año del envío
 * es siempre el de la Ciudad de México, que es el calendario de la empresa.
 */
export function leerEnvios(
  t: Tabla,
  zona: string = ZONA_APPS_SCRIPT,
): { envios: EnvioLegado[]; ilegibles: Ilegible[] } {
  const envios: EnvioLegado[] = [];
  const ilegibles: Ilegible[] = [];

  for (const { fila, valores } of t.filas) {
    const folio = textoDe(valor(t, valores, "No. Cotización"));
    const m = folio.match(FOLIO_SIN_VERSION);
    if (!m) {
      ilegibles.push({ fila, motivo: `«No. Cotización» no tiene la forma PCOTOP-NNN: «${folio}»` });
      continue;
    }
    const version = enteroDe(valor(t, valores, "Versión"));
    if (version === null) {
      ilegibles.push({ fila, motivo: "«Versión» no es un número entero" });
      continue;
    }
    const hora = valor(t, valores, "Hora");
    if (fraccionDeHora(hora) === null) {
      ilegibles.push({ fila, motivo: `«Hora» no es una hora: «${textoDe(hora)}»` });
      continue;
    }
    const enviada = fechaYHora(valor(t, valores, "Fecha"), hora, zona);
    if (!enviada) {
      ilegibles.push({ fila, motivo: "«Fecha» no es una fecha de la hoja (o está fuera de 2020–2039)" });
      continue;
    }
    envios.push({
      fila,
      numero: Number(m[1]),
      anio: m[2] ? Number(m[2]) : anioEn(enviada),
      version,
      enviada,
      cliente: textoDe(valor(t, valores, "Cliente")),
    });
  }
  return { envios, ilegibles };
}

// ── El plan ───────────────────────────────────────────────────────────────────

export interface VersionEnErp {
  numero: number;
  anio: number;
  version: number;
  estatus: string;
  fechaEnvio: Date | null;
  fechaSolicitud: Date | null;
  cliente: string;
}

/** Una versión con todos sus envíos de la hoja. */
export interface EnvioAgrupado {
  numero: number;
  anio: number;
  version: number;
  /** El último. */
  fechaEnvio: Date;
  /** El primero: es el que tiene que ser posterior a la solicitud. */
  primerEnvio: Date;
  filas: number[];
  /** Los clientes que dicen sus renglones, sin repetir. */
  clientes: string[];
}

export interface PlanEnvios {
  /** `fecha_envio` vacía en el ERP: se llena. */
  llenar: EnvioAgrupado[];
  /** El ERP ya tiene esa misma fecha. */
  iguales: EnvioAgrupado[];
  /** El ERP tiene otra: se queda la del ERP. */
  distintas: Array<EnvioAgrupado & { enErp: Date }>;
  /** Para el ERP la versión no ha salido. */
  sinEnviar: Array<EnvioAgrupado & { estatus: string }>;
  /** Puede ser otra cotización con el mismo número: no se escribe. */
  dudosos: Array<EnvioAgrupado & { motivo: string }>;
  /** El número existe con ese año, pero no esa versión. */
  sinVersion: EnvioAgrupado[];
  /** Ni el número con ese año. */
  sinCotizacion: EnvioAgrupado[];
}

const ESTATUS_SIN_ENVIO = new Set(["PROCESO", "REVISION"]);
const llave = (numero: number, anio: number, version?: number) =>
  version === undefined ? `${numero}|${anio}` : `${numero}|${anio}|${version}`;

export function agruparEnvios(envios: EnvioLegado[]): EnvioAgrupado[] {
  const grupos = new Map<string, EnvioAgrupado>();
  for (const e of envios) {
    const k = llave(e.numero, e.anio, e.version);
    const g = grupos.get(k);
    if (!g) {
      grupos.set(k, {
        numero: e.numero,
        anio: e.anio,
        version: e.version,
        fechaEnvio: e.enviada,
        primerEnvio: e.enviada,
        filas: [e.fila],
        clientes: e.cliente ? [e.cliente] : [],
      });
      continue;
    }
    g.filas.push(e.fila);
    if (e.enviada > g.fechaEnvio) g.fechaEnvio = e.enviada;
    if (e.enviada < g.primerEnvio) g.primerEnvio = e.enviada;
    if (e.cliente && !g.clientes.includes(e.cliente)) g.clientes.push(e.cliente);
  }
  return [...grupos.values()].sort((a, b) => a.anio - b.anio || a.numero - b.numero || a.version - b.version);
}

/**
 * Por qué ese envío podría no ser de esa cotización, o `null` si nada lo
 * contradice. Los días se comparan en hora de México: `fecha_solicitud` es un
 * día, no un instante.
 */
function motivoDeDuda(g: EnvioAgrupado, v: VersionEnErp): string | null {
  if (v.fechaSolicitud && diaEn(g.primerEnvio) < diaEn(v.fechaSolicitud)) {
    return (
      `se envió el ${diaEn(g.primerEnvio)}, antes de su fecha de solicitud en el ERP ` +
      `(${diaEn(v.fechaSolicitud)}): probablemente es la del año anterior`
    );
  }
  const enErp = normalizarRazonSocial(v.cliente);
  const otros = g.clientes.filter((c) => normalizarRazonSocial(c) !== enErp);
  if (enErp && otros.length > 0) {
    return `la hoja dice «${otros.join("», «")}» y el ERP «${v.cliente}»`;
  }
  return null;
}

export function planearEnvios(envios: EnvioLegado[], erp: VersionEnErp[]): PlanEnvios {
  const plan: PlanEnvios = {
    llenar: [],
    iguales: [],
    distintas: [],
    sinEnviar: [],
    dudosos: [],
    sinVersion: [],
    sinCotizacion: [],
  };
  const porVersion = new Map(erp.map((v) => [llave(v.numero, v.anio, v.version), v]));
  const numeros = new Set(erp.map((v) => llave(v.numero, v.anio)));

  for (const g of agruparEnvios(envios)) {
    const v = porVersion.get(llave(g.numero, g.anio, g.version));
    if (!v) {
      (numeros.has(llave(g.numero, g.anio)) ? plan.sinVersion : plan.sinCotizacion).push(g);
      continue;
    }
    // Antes que nada: si no es la misma cotización, su estatus y su fecha no
    // dicen nada de este envío.
    const motivo = motivoDeDuda(g, v);
    if (motivo) {
      plan.dudosos.push({ ...g, motivo });
    } else if (ESTATUS_SIN_ENVIO.has(v.estatus)) {
      plan.sinEnviar.push({ ...g, estatus: v.estatus });
    } else if (!v.fechaEnvio) {
      plan.llenar.push(g);
    } else if (mismoSegundo(v.fechaEnvio, g.fechaEnvio)) {
      plan.iguales.push(g);
    } else {
      plan.distintas.push({ ...g, enErp: v.fechaEnvio });
    }
  }
  return plan;
}

// ── Las escrituras ────────────────────────────────────────────────────────────

/**
 * Por cada versión que se llena: el UPDATE y su línea de bitácora.
 *
 * El `fecha_envio IS NULL` del UPDATE no sobra: si alguien envía desde el ERP
 * entre el reporte y la escritura, su fecha gana y esta no la pisa. La
 * bitácora solo se escribe si la fila quedó con la fecha de la hoja, así que
 * en ese caso tampoco miente.
 */
export function sentenciasEnvios<T>(
  sql: ConsultaSql<T>,
  plan: PlanEnvios,
  usuario: string,
  nuevoId: () => string = () => crypto.randomUUID(),
): T[] {
  return plan.llenar.flatMap((g) => {
    const fecha = g.fechaEnvio.toISOString();
    const detalle =
      `Versión ${g.version}: enviada al cliente el ${fechaLegible(g.fechaEnvio)} (hora de México). ` +
      `Tomado de Log Envios del Apps Script, ${g.filas.length === 1 ? "fila" : "filas"} ${g.filas.join(", ")}.`;
    return [
      sql`UPDATE cotizaciones SET fecha_envio = ${fecha}, updated_at = now()
           WHERE numero = ${g.numero} AND anio = ${g.anio} AND version = ${g.version}
             AND fecha_envio IS NULL`,
      sql`INSERT INTO bitacora (id, accion, usuario, referencia, detalle)
           SELECT ${nuevoId()}, 'FECHA_ENVIO_IMPORTADA', ${usuario}, ${cotPk(g.numero, g.anio)}, ${detalle}
            WHERE EXISTS (SELECT 1 FROM cotizaciones
                           WHERE numero = ${g.numero} AND anio = ${g.anio} AND version = ${g.version}
                             AND fecha_envio = ${fecha})`,
    ];
  });
}
