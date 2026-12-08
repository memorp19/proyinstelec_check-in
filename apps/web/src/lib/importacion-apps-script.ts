/**
 * Lo común de los importadores que leen pestañas del Apps Script: Log Envios,
 * OT_Responsables y, cuando se decida, Aprobaciones.
 *
 * Dos reglas que valen para todos:
 *
 * - **Las columnas se buscan por su encabezado, no por su posición.** El Apps
 *   Script agrega columnas al final cuando las necesita (Hist_Montos ya trae
 *   seis que su propio código no declara). Leer por posición se rompería en
 *   silencio con la siguiente; leer por nombre falla en voz alta y dice cuál
 *   falta.
 * - **Una fecha de la hoja es una hora de pared, no un instante.** Sheets y
 *   Excel guardan un serial —días desde 1899-12-30, con la hora en la
 *   fracción— que significa «tal día a tal hora en la zona del archivo». El
 *   instante se construye una sola vez, aquí, con esa zona.
 */

/** Lo que devuelve la API de Sheets con `UNFORMATTED_VALUE`, o una celda de .xlsx ya tipada. */
export type ValorHoja = string | number | boolean | null | undefined;

/**
 * La zona de los archivos que leen estos importadores: el catálogo «Pruebas» y
 * el Histórico. Los controles de Cotizaciones, Proceso y OT están en la de Los
 * Ángeles, y quien los lea tiene que pasar esa.
 */
export const ZONA_APPS_SCRIPT = "America/Mexico_City";

// ── La pestaña ────────────────────────────────────────────────────────────────

export interface Tabla {
  hoja: string;
  /** Encabezado → índice de columna (base 0). */
  columnas: Map<string, number>;
  /** Solo los renglones con algún dato. `fila` es el número de fila de la hoja (base 1). */
  filas: Array<{ fila: number; valores: ValorHoja[] }>;
}

const vacio = (v: ValorHoja) => v === undefined || v === null || String(v).trim() === "";

/**
 * Una matriz con el encabezado en la primera fila.
 *
 * Si falta alguna columna requerida no se adivina: se detiene y las nombra.
 */
export function tablaDesdeMatriz(
  matriz: ValorHoja[][],
  requeridas: readonly string[],
  hoja: string,
): Tabla {
  const columnas = new Map<string, number>();
  (matriz[0] ?? []).forEach((e, i) => {
    const nombre = String(e ?? "").trim();
    // Si un encabezado se repite gana el primero, que es el que el código
    // del Apps Script encuentra con indexOf.
    if (nombre && !columnas.has(nombre)) columnas.set(nombre, i);
  });

  const faltan = requeridas.filter((r) => !columnas.has(r));
  if (faltan.length > 0) {
    throw new Error(
      `La pestaña «${hoja}» no tiene ${faltan.length === 1 ? "la columna" : "las columnas"} ` +
        `${faltan.map((f) => `«${f}»`).join(", ")}. Tiene: ${[...columnas.keys()].join(", ")}`,
    );
  }

  const filas: Tabla["filas"] = [];
  for (let i = 1; i < matriz.length; i++) {
    const valores = matriz[i] ?? [];
    if (valores.some((v) => !vacio(v))) filas.push({ fila: i + 1, valores });
  }
  return { hoja, columnas, filas };
}

export function valor(t: Tabla, valores: ValorHoja[], columna: string): ValorHoja {
  const i = t.columnas.get(columna);
  return i === undefined ? undefined : valores[i];
}

/** El texto de una celda. Un entero se entrega sin decimales ni notación científica. */
export function textoDe(v: ValorHoja): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return String(v).trim();
}

/** Un entero no negativo, venga como número o como texto. `null` si no lo es. */
export function enteroDe(v: ValorHoja): number | null {
  const t = textoDe(v);
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** «Sí», «Si», «No», o un booleano. `null` si es otra cosa: no se adivina. */
export function siNoDe(v: ValorHoja): boolean | null {
  if (typeof v === "boolean") return v;
  const t = textoDe(v).toLowerCase();
  if (t === "sí" || t === "si") return true;
  if (t === "no") return false;
  return null;
}

// ── Fechas ────────────────────────────────────────────────────────────────────

/**
 * Del 1 ene 2020 al 31 dic 2039. Igual que en el importador de 2026: un año
 * tecleado en una columna de fecha (`2026`) es un serial válido de 1905, y sin
 * acotar entraría como fecha.
 */
const SERIAL_MINIMO = 43831;
const SERIAL_MAXIMO = 51135;
const ORIGEN_SERIAL = Date.UTC(1899, 11, 30);

/** Lo que marca el reloj de `zona` en ese instante, leído como si fuera UTC. */
function relojEn(instante: number, zona: string): number {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: zona,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instante));
  const p = (tipo: string) => Number(partes.find((x) => x.type === tipo)?.value ?? 0);
  return Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute"), p("second"));
}

/**
 * Serial → instante, leyendo el serial como hora de pared en `zona`.
 *
 * El desfase se pide a `Intl` y no se fija en -6: la Ciudad de México tuvo
 * horario de verano hasta octubre de 2022, y una fecha de antes se correría
 * una hora. Dos vueltas bastan para cualquier zona sin cambio a esa hora.
 */
export function instanteLocal(serial: ValorHoja, zona: string = ZONA_APPS_SCRIPT): Date | null {
  if (typeof serial !== "number" || !Number.isFinite(serial)) return null;
  if (serial < SERIAL_MINIMO || serial > SERIAL_MAXIMO) return null;

  // Redondeado al segundo: la fracción de un serial no es exacta en binario.
  const pared = ORIGEN_SERIAL + Math.round(serial * 86_400) * 1000;
  let instante = pared - (relojEn(pared, zona) - pared);
  instante = pared - (relojEn(instante, zona) - instante);
  return new Date(instante);
}

/**
 * La hora de una celda, como fracción del día.
 *
 * - Un número: su fracción. Puede traer solo la hora o una fecha completa,
 *   según cómo se capturó; la parte entera no se usa.
 * - Un texto `14:05` o `14:05:30`: la celda tenía formato de texto.
 * - Vacía: `undefined`, que no es lo mismo que medianoche.
 * - Cualquier otra cosa: `null`. No se adivina.
 */
export function fraccionDeHora(v: ValorHoja): number | null | undefined {
  if (vacio(v)) return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v - Math.floor(v) : null;
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) return null;
  return (h * 3600 + mi * 60 + s) / 86_400;
}

/**
 * Una fecha y una hora que la hoja guarda en dos columnas (Log Envios,
 * Aprobaciones).
 *
 * Con hora, el día de una y la hora de la otra. Sin hora, la fecha tal cual:
 * si la celda de fecha traía hora, se conserva; si no, queda la medianoche de
 * ese día en `zona`, que sigue siendo ese día en México. Una hora que no se
 * puede leer da `null`: la medianoche inventada haría arbitrario cuál de dos
 * envíos del mismo día fue el último.
 */
export function fechaYHora(
  fecha: ValorHoja,
  hora: ValorHoja,
  zona: string = ZONA_APPS_SCRIPT,
): Date | null {
  if (typeof fecha !== "number" || !Number.isFinite(fecha)) return null;
  const fraccion = fraccionDeHora(hora);
  if (fraccion === null) return null;
  if (fraccion === undefined) return instanteLocal(fecha, zona);
  return instanteLocal(Math.floor(fecha) + fraccion, zona);
}

/** El día del calendario en `zona`, `AAAA-MM-DD`: para comparar días, no instantes. */
export function diaEn(instante: Date, zona: string = ZONA_APPS_SCRIPT): string {
  return new Date(relojEn(instante.getTime(), zona)).toISOString().slice(0, 10);
}

/** El año del calendario en `zona`: el 31 dic a las 23:30 en México sigue siendo ese año. */
export function anioEn(instante: Date, zona: string = ZONA_APPS_SCRIPT): number {
  return new Date(relojEn(instante.getTime(), zona)).getUTCFullYear();
}

/** «26/11/2026 14:05» en `zona`, para los reportes y la bitácora. */
export function fechaLegible(instante: Date, zona: string = ZONA_APPS_SCRIPT): string {
  const r = new Date(relojEn(instante.getTime(), zona));
  const d = (n: number) => String(n).padStart(2, "0");
  return (
    `${d(r.getUTCDate())}/${d(r.getUTCMonth() + 1)}/${r.getUTCFullYear()} ` +
    `${d(r.getUTCHours())}:${d(r.getUTCMinutes())}`
  );
}

/** Dos instantes que la hoja y la base guardan con distinta precisión (segundos contra milisegundos). */
export function mismoSegundo(a: Date, b: Date): boolean {
  return Math.abs(a.getTime() - b.getTime()) < 1000;
}
