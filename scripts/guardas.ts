/**
 * Guardas comunes de los scripts que escriben en la base.
 *
 * Nacieron en el importador de 2026 (`scripts/importar-excel-2026.ts`, PR #18)
 * y se extrajeron aquí al necesitarlas el segundo script. La idea es siempre la
 * misma: **no se escribe por accidente**. Sin `--aplicar` solo se reporta, y
 * para escribir hay que teclear el host al que se escribe.
 */
import type { NeonQueryFunction } from "@neondatabase/serverless";

/** El cliente tal como lo devuelve `neon(url)`: sin modo arreglo ni resultados completos. */
type Sql = NeonQueryFunction<false, false>;

export interface Banderas {
  /** Escribe de verdad. */
  aplicar: boolean;
  /** Escribe y revierte: comprueba tipos y restricciones sin dejar renglones. */
  ensayo: boolean;
  /**
   * Lo que quien ejecuta afirma tener delante: el host, o `host/base` cuando
   * la base no es `neondb` (ver `verificarDestino`).
   */
  destino: string | null;
  escribe: boolean;
}

export function leerBanderas(argv: string[] = process.argv): Banderas {
  const aplicar = argv.includes("--aplicar");
  const ensayo = argv.includes("--ensayo");
  return {
    aplicar,
    ensayo,
    destino: (argv.find((a) => a.startsWith("--destino=")) ?? "").split("=")[1] || null,
    escribe: aplicar || ensayo,
  };
}

/** El valor de `--algo=valor`, o `null`. */
export function opcion(nombre: string, argv: string[] = process.argv): string | null {
  const arg = argv.find((a) => a.startsWith(`--${nombre}=`));
  if (!arg) return null;
  return arg.slice(nombre.length + 3) || null;
}

/** La base que Neon crea en cada rama. Nombrarla en `--destino` es opcional. */
const BASE_POR_OMISION = "neondb";

/**
 * La base a la que apunta `DATABASE_URL`, si es de ese host.
 *
 * Una rama de Neon puede tener varias bases —recarga-2026 tiene `neondb`, y el
 * ensayo del corte vive en otra—, y todas comparten host. El host solo no dice
 * en cuál se va a escribir.
 */
export function baseConectada(host: string, url = process.env.DATABASE_URL): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    // Con o sin puerto: los scripts sacan el host con `.host`, pero uno que
    // usara `.hostname` no debe apagar esta revisión sin decir nada.
    if (u.host !== host && u.hostname !== host) return null;
    return decodeURIComponent(u.pathname.replace(/^\/+/, "")) || null;
  } catch {
    return null;
  }
}

/**
 * Lo que hay que escribir en `--destino` para la base conectada: el host solo
 * en `neondb`, `host/base` en cualquier otra. Es lo que los scripts sugieren
 * al terminar un reporte; sugerir el host solo en otra base haría fallar la
 * guarda al seguir la indicación.
 */
export function destinoSugerido(host: string, url = process.env.DATABASE_URL): string {
  const base = baseConectada(host, url);
  return base && base !== BASE_POR_OMISION ? `${host}/${base}` : host;
}

/**
 * Dos hosts que son la misma base de Neon.
 *
 * Cada rama tiene dos: el directo (`ep-xxx.…`) y el del pooler
 * (`ep-xxx-pooler.…`). Si `PRODUCTION_DATABASE_HOST` tiene uno y
 * `DATABASE_URL` el otro, comparar el texto tal cual dejaría pasar una
 * escritura a producción.
 */
export function mismoEndpoint(a: string, b: string): boolean {
  const normal = (h: string) =>
    h.trim().toLowerCase().replace(/:\d+$/, "").replace(/^([^.]+)-pooler\./, "$1.");
  return normal(a) === normal(b);
}

/**
 * Escribir exige nombrar el host al que se escribe, y la base si no es la de
 * siempre.
 *
 * `DATABASE_URL` apunta a lo que tenga el `.env.local` de quien ejecuta.
 * Teclear el destino es la confirmación de que quien corre esto sabe en qué
 * base está parado; y si ese host es el de producción, no se ejecuta.
 *
 * `--destino=<host>` sigue valiendo para `neondb`. Para cualquier otra base del
 * mismo host hay que escribir `--destino=<host>/<base>`: es justo el caso en que
 * el host coincide y la base no, y se borraría un año en la base equivocada.
 */
export function verificarDestino(host: string, banderas: Banderas, queHace: string): void {
  const base = baseConectada(host);
  const destinoCompleto = destinoSugerido(host);
  console.log(`🔌  Base: ${host}${base ? ` · base «${base}»` : ""}\n`);

  const produccion = process.env.PRODUCTION_DATABASE_HOST?.trim();

  /**
   * Sin la variable, la guarda de producción no guarda nada — y callarlo es
   * peor que no tenerla: quien ejecuta cree estar protegido. Solo se exige
   * cuando se va a escribir; para un reporte no hace falta.
   */
  if (!produccion && banderas.escribe) {
    console.error(
      "❌  PRODUCTION_DATABASE_HOST no está definida, así que la guarda de producción\n" +
        "    NO puede comprobar nada. Defínela en apps/web/.env.local —aunque sea con el\n" +
        "    host de producción de otro— antes de escribir.\n",
    );
    process.exit(1);
  }

  if (produccion && mismoEndpoint(host, produccion)) {
    console.error(
      `❌  ${host} es el host de producción (PRODUCTION_DATABASE_HOST).\n` +
        `    ${queHace}; no se ejecuta aquí.\n` +
        "    Hazlo sobre una rama de Neon y promuévela.",
    );
    process.exit(1);
  }

  if (!banderas.escribe) return;

  if (!banderas.destino) {
    console.error(`❌  Para escribir hay que nombrar el destino:\n       --destino=${destinoCompleto}`);
    process.exit(1);
    return;
  }
  const [hostDestino, ...partes] = banderas.destino.split("/");
  const baseDestino = partes.join("/") || null;
  if (hostDestino !== host) {
    console.error(`❌  --destino=${banderas.destino} no es la base conectada (${destinoCompleto}). No se escribe nada.`);
    process.exit(1);
    return;
  }
  if (baseDestino !== null && baseDestino !== (base ?? BASE_POR_OMISION)) {
    console.error(
      `❌  --destino nombra la base «${baseDestino}», pero la conexión es a «${base ?? BASE_POR_OMISION}». ` +
        "No se escribe nada.",
    );
    process.exit(1);
    return;
  }
  if (baseDestino === null && base && base !== BASE_POR_OMISION) {
    console.error(
      `❌  La conexión es a la base «${base}», que comparte host con otras. Nómbrala en el destino:\n` +
        `       --destino=${destinoCompleto}`,
    );
    process.exit(1);
  }
}

// ── El ensayo ─────────────────────────────────────────────────────────────────

export const MARCA_ENSAYO = "ENSAYO_ROLLBACK_DELIBERADO";

/**
 * Hace fallar la transacción a propósito, para el modo de ensayo: todas las
 * escrituras se ejecutan de verdad —y sus restricciones se comprueban— pero el
 * lote revierte y no queda nada.
 *
 * Es un cast imposible y no un `RAISE EXCEPTION` dentro de un bloque `DO`
 * porque ahí el cuerpo va entre `$$...$$`: un `$1` dentro de esas comillas no
 * es un parámetro sino texto literal, así que la sentencia declararía cero
 * parámetros y el driver mandaría uno.
 */
export function abortarEnsayo(sql: Sql) {
  return sql`SELECT CAST(${MARCA_ENSAYO} AS integer)`;
}

/** Postgres incluye el valor rechazado en el mensaje: así se reconoce. */
export function esAbortoDeEnsayo(err: unknown): boolean {
  return (err instanceof Error ? err.message : String(err)).includes(MARCA_ENSAYO);
}

/**
 * Corre el lote en una sola transacción. En ensayo, le añade el aborto al final
 * y devuelve `false` cuando revirtió como se esperaba.
 */
export async function ejecutarLote(
  sql: Sql,
  lote: unknown[],
  banderas: Banderas,
): Promise<{ aplicado: boolean }> {
  const consultas = banderas.ensayo ? [...lote, abortarEnsayo(sql)] : lote;
  try {
    await sql.transaction(consultas as Parameters<typeof sql.transaction>[0]);
    return { aplicado: true };
  } catch (err) {
    if (banderas.ensayo && esAbortoDeEnsayo(err)) return { aplicado: false };
    throw err;
  }
}
