/**
 * Cómo leen los importadores las hojas del Apps Script, sin exportar a mano.
 *
 * - `leerPestana`: una pestaña con encabezado en la fila 1 (Log Envios,
 *   OT_Responsables), de Google Sheets o de un .xlsx. Las dos fuentes entregan
 *   lo mismo —una matriz con las fechas como seriales—, así que de ahí en
 *   adelante hay un solo camino.
 * - `libroDeDrive`: un libro completo de Drive como .xlsx en memoria, para los
 *   importadores que ya leen .xlsx (el catálogo, los Controles).
 *
 * **De Google solo se lee.** El cliente rechaza cualquier petición que no sea
 * GET antes de que salga: con el OAuth de desarrollo el token puede escribir en
 * todo el Drive de quien programa, y un importador no tiene por qué.
 */
import { readFileSync } from "node:fs";
import { google } from "googleapis";
import { LibroExcel, type Fila } from "../apps/web/src/lib/excel";
import { ALCANCES, autenticar, modoDeGoogle } from "../apps/web/src/lib/google-auth";
import { ZONA_APPS_SCRIPT, type ValorHoja } from "../apps/web/src/lib/importacion-apps-script";

const SOLO_LECTURA_SHEETS = "https://www.googleapis.com/auth/spreadsheets.readonly";

export interface PestanaLeida {
  matriz: ValorHoja[][];
  /** La zona en la que la hoja guarda sus horas. */
  zona: string;
  de: string;
}

/** `A` → 0, `AB` → 27. */
function indiceDeColumna(letras: string): number {
  let n = 0;
  for (const ch of letras.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * Las filas de un .xlsx como la matriz que entrega la API de Sheets: los
 * números como número (así las fechas siguen siendo seriales), los booleanos
 * como booleano, y cada valor en su columna aunque las de en medio vengan
 * vacías.
 */
export function matrizDeFilas(filas: Array<{ numero: number; celdas: Fila }>): ValorHoja[][] {
  const matriz: ValorHoja[][] = [];
  for (const { numero, celdas } of filas) {
    const fila: ValorHoja[] = [];
    for (const [columna, c] of Object.entries(celdas)) {
      fila[indiceDeColumna(columna)] =
        c.tipo === "n" ? Number(c.valor) : c.tipo === "b" ? c.valor === "1" : c.valor;
    }
    matriz[numero - 1] = fila;
  }
  return Array.from(matriz, (f) => f ?? []);
}

/**
 * Un .xlsx no guarda la zona del archivo del que salió. Se usa la de México,
 * que es la del catálogo y la del Histórico; para otro archivo, `--zona`.
 */
function deArchivo(ruta: string, hoja: string, zona: string | null): PestanaLeida {
  const libro = LibroExcel.desdeBuffer(readFileSync(ruta));
  return { matriz: matrizDeFilas(libro.filas(hoja)), zona: zona ?? ZONA_APPS_SCRIPT, de: ruta };
}

/**
 * Hace que el cliente de Google rechace todo lo que no sea GET.
 *
 * googleapis manda cada llamada de Drive y de Sheets por `request()` del
 * cliente de autenticación, así que basta con envolverlo. El refresco del
 * token va por otro camino y no se bloquea, que es lo correcto.
 *
 * Con el OAuth de desarrollo es la ÚNICA protección: el token trae el alcance
 * `drive` completo. Por eso nada aquí activa `http2: true`, que en googleapis
 * usa su propio transporte y se saltaría este bloqueo sin avisar.
 */
export function soloLectura(cliente: unknown): void {
  const c = cliente as { request: (opts: { method?: string; url?: string }, ...resto: unknown[]) => unknown };
  const original = c.request.bind(c);
  c.request = (opts, ...resto) => {
    const metodo = String(opts?.method ?? "GET").toUpperCase();
    if (metodo !== "GET") throw new Error(`Bloqueado: el importador solo lee (${metodo} ${opts?.url ?? ""})`);
    return original(opts, ...resto);
  };
}

const SOLO_LECTURA_DRIVE = "https://www.googleapis.com/auth/drive.readonly";

/**
 * Un cliente de Google que solo puede leer, en el modo que toque.
 *
 * Con el OAuth de desarrollo (`GOOGLE_OAUTH_CLIENTE`), el token trae los
 * alcances del ERP y pedir otro lo rechaza, así que se pide `drive` y el
 * bloqueo de arriba hace el resto. Con la cuenta de servicio se pide de una
 * vez el alcance de solo lectura.
 */
export async function googleSoloLectura(alcanceDeCuentaDeServicio: string) {
  const auth = await autenticar(
    modoDeGoogle() === "oauth-de-usuario" ? [ALCANCES.DRIVE] : [alcanceDeCuentaDeServicio],
  );
  soloLectura(auth);
  return auth;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const HOJA_DE_GOOGLE = "application/vnd.google-apps.spreadsheet";

/**
 * Un libro de Drive como .xlsx, en memoria y sin escribir nada a disco.
 *
 * - Si es un .xlsx subido (el formato PFAD-024), se baja tal cual.
 * - Si es una Hoja de Google (los Controles), se **exporta** a .xlsx: es el
 *   mismo convertidor que «Archivo → Descargar → Microsoft Excel», así que el
 *   lector de .xlsx de siempre lo lee igual, con sus formatos de fecha.
 *
 * Las dos son peticiones GET. Así el día del corte no hace falta exportar a
 * mano ni copiar archivos con datos de clientes a la carpeta `importacion/`.
 */
export async function libroDeDrive(fileId: string): Promise<{ libro: LibroExcel; de: string }> {
  const auth = await googleSoloLectura(SOLO_LECTURA_DRIVE);
  const drive = google.drive({ version: "v3", auth });
  const meta = await drive.files.get({ fileId, fields: "name,mimeType", supportsAllDrives: true });
  const nombre = meta.data.name ?? fileId;

  let datos: ArrayBuffer;
  if (meta.data.mimeType === HOJA_DE_GOOGLE) {
    const r = await drive.files.export({ fileId, mimeType: XLSX }, { responseType: "arraybuffer" });
    datos = r.data as ArrayBuffer;
  } else if (meta.data.mimeType === XLSX) {
    const r = await drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" });
    datos = r.data as ArrayBuffer;
  } else {
    throw new Error(`«${nombre}» no es una Hoja de Google ni un .xlsx (${meta.data.mimeType})`);
  }
  return { libro: LibroExcel.desdeBuffer(Buffer.from(datos)), de: `Drive «${nombre}»` };
}

/**
 * La zona sale del propio archivo: es la que usó Sheets para guardar cada
 * hora. El catálogo y el Histórico están en la de México, pero los Controles
 * están en la de Los Ángeles, y suponerla daría horas corridas.
 */
async function deGoogle(libro: string, hoja: string, zona: string | null): Promise<PestanaLeida> {
  const auth = await googleSoloLectura(SOLO_LECTURA_SHEETS);
  const sheets = google.sheets({ version: "v4", auth });

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: libro,
    fields: "properties(title,timeZone)",
  });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: libro,
    range: `'${hoja.replace(/'/g, "''")}'`,
    valueRenderOption: "UNFORMATTED_VALUE",
    dateTimeRenderOption: "SERIAL_NUMBER",
  });
  return {
    matriz: (res.data.values ?? []) as ValorHoja[][],
    zona: zona ?? meta.data.properties?.timeZone ?? ZONA_APPS_SCRIPT,
    de: `Google Sheets «${meta.data.properties?.title ?? libro}»`,
  };
}

export async function leerPestana(params: {
  hoja: string;
  libro: string | null;
  archivo: string | null;
  zona: string | null;
}): Promise<PestanaLeida> {
  if (params.archivo) return deArchivo(params.archivo, params.hoja, params.zona);
  if (params.libro) return deGoogle(params.libro, params.hoja, params.zona);
  throw new Error("Falta de dónde leer: --libro=<id de la hoja de Google> o --archivo=<.xlsx exportado>");
}
