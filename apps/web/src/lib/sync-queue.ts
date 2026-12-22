import { addToQueue, getAllItems, removeItem, updateItem, type SyncItemType, type SyncQueueItem } from "./idb";
import { bytesABase64 } from "./foto-jornada";
import { cambiarJornadaLocal } from "./jornada-local";

/**
 * La cola de la app de campo: lo que se registró sin señal —o con la señal
 * cayéndose— espera en el teléfono y se manda solo al volver.
 *
 * Antes la cola guardaba, pero nadie la mandaba: un check-in sin señal nunca
 * llegaba al servidor, y sus fotos no se guardaban en ningún lado.
 *
 * **Tres cosas, en este orden:**
 * 1. el check-in → `POST /api/jornada`, que da el id de la jornada;
 * 2. el check-out → `PATCH /api/jornada/{id}`;
 * 3. las fotos → `POST /api/upload { tipo, jornadaId, base64 }`.
 *
 * Un check-in hecho sin señal todavía no tiene id del servidor: su check-out y
 * sus fotos lo nombran por el id de la cola, y se les cambia por el de verdad
 * en cuanto el check-in entra.
 *
 * **Sin duplicados:**
 * - check-in: si entró pero la respuesta se perdió, el reintento recibe 409
 *   con la jornada abierta, y esa se adopta **si es del mismo proyecto**. Si
 *   es de otro, no es este check-in: queda como error a la vista, para que
 *   la persona cierre aquella y vuelva a registrarlo;
 * - check-out: si ya estaba cerrada (409), cuenta como hecho;
 * - foto: el servidor la pone en su jornada una sola vez, y a un reintento le
 *   devuelve la que ya estaba;
 * - una sola pasada a la vez, también entre pestañas (Web Locks).
 *
 * **Qué se reintenta:**
 * - sin red: se queda, sin contar intentos, porque se puede pasar horas sin
 *   señal y la señal vuelve sin avisar;
 * - 5xx, 401, 408, 429, o «actualiza la aplicación»: se queda, pero cada
 *   respuesta así cuenta un intento (`attempts`) y la siguiente espera el
 *   doble —1, 2, 4… minutos, hasta 30—. Si no, una sesión vencida repetía
 *   el 401 cada minuto para siempre. El tope es de la espera, no de los
 *   intentos: tirarlo después de N sería volver a perder fichajes. Al abrir
 *   la app o al volver la señal se intenta ya, sin esperar; y desde el
 *   tercer intento la pantalla dice por qué no sube;
 * - un 2xx sin el cuerpo que manda el servidor (`jornadaId`, `duracionMinutos`,
 *   `driveFileId`): no vino de él, y se trata igual. Un portal cautivo —el
 *   wifi de una obra, el de un hotel— contesta 200 con su página, y darlo por
 *   hecho borraba el registro con la jornada abierta en el servidor;
 * - la foto de salida con la jornada aún abierta (409): espera a su check-out;
 * - lo demás (400, 403, 404, 413, 415) no se arregla solo: **no se borra**.
 *   Queda en el teléfono como error (`status: "error"`), con lo que depende de
 *   ello detenido, y la pantalla lo muestra hasta que la persona lo cierra.
 *   Sobrevive a recargar: vive en IndexedDB, no en la pantalla. Borrarlo era
 *   perder un día de trabajo sin que nadie se enterara.
 */

export type Momento = "checkin" | "checkout";

export interface PayloadCheckin {
  proyectoId: string;
  checkIn: { timestamp: string; lat: number; lng: number; precision: number; deviceInfo?: unknown };
}

export interface PayloadCheckout {
  jornadaId: string;
  checkOut: {
    timestamp: string;
    lat: number;
    lng: number;
    precision: number;
    observaciones?: string;
    deviceInfo?: unknown;
  };
}

export interface PayloadFoto {
  momento: Momento;
  jornadaId: string;
  /** Ya comprimida. Como bytes y no como `Blob`: así la guarda bien cualquier navegador. */
  bytes: ArrayBuffer;
}

// ── Avisos a la pantalla ──────────────────────────────────────────────────────

/** Algo cambió en la cola: hay que volver a contar. */
export const EVENTO_COLA = "cola-campo";
/** Llegó algo nuevo: que se mande ya, si hay señal. */
export const EVENTO_DESPERTAR = "cola-campo:despertar";
/** Un check-in de la cola ya tiene id del servidor: `{ deCola, delServidor }`. */
export const EVENTO_JORNADA = "cola-campo:jornada";
/** Algo falló fuera de la cola (no se pudo guardar la foto): `{ mensaje }`. */
export const EVENTO_ERROR = "cola-campo:error";

function avisar(nombre: string, detalle?: unknown): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(nombre, { detail: detalle }));
}

/** Pide que la cola se mande ya (si hay señal). */
export function despertarCola(): void {
  avisar(EVENTO_DESPERTAR);
}

/** Para que la pantalla diga algo que pasó fuera de la cola (no se pudo guardar la foto). */
export function avisarErrorDeCola(mensaje: string): void {
  avisar(EVENTO_ERROR, { mensaje });
}

/**
 * «Faltan 1 registro y 2 fotos por subir», para la pantalla. Vacío si no
 * falta nada.
 */
export function faltanPorSubir(c: { registros: number; fotos: number }): string {
  const cuanto = cuantos(c);
  if (!cuanto) return "";
  return `${c.registros + c.fotos === 1 ? "Falta" : "Faltan"} ${cuanto} por subir`;
}

/** «1 registro y 2 fotos». */
function cuantos(c: { registros: number; fotos: number }): string {
  return [
    c.registros > 0 ? `${c.registros} ${c.registros === 1 ? "registro" : "registros"}` : "",
    c.fotos > 0 ? `${c.fotos} ${c.fotos === 1 ? "foto" : "fotos"}` : "",
  ]
    .filter(Boolean)
    .join(" y ");
}

const esRegistro = (i: SyncQueueItem) => i.type === "checkin" || i.type === "checkout";
/** Lo que todavía se va a mandar: todo menos los errores y lo que detienen. */
const vivo = (i: SyncQueueItem) => i.status !== "error";

// ── Encolar y contar ──────────────────────────────────────────────────────────

let ultimaAlta = 0;

/**
 * El momento del alta, estrictamente creciente en esta pestaña. La cola se
 * manda en orden de `createdAt`; dos altas en el mismo milisegundo (la foto
 * justo después de su registro) empataban, y el desempate lo hacía el id, que
 * es aleatorio.
 */
function momentoDeAlta(): string {
  ultimaAlta = Math.max(Date.now(), ultimaAlta + 1);
  return new Date(ultimaAlta).toISOString();
}

export async function enqueue(type: SyncItemType, payload: unknown): Promise<string> {
  const id = crypto.randomUUID();
  await addToQueue({
    id,
    type,
    payload,
    status: "pending",
    attempts: 0,
    createdAt: momentoDeAlta(),
  });
  avisar(EVENTO_COLA);
  return id;
}

/** Deja la foto (ya comprimida) en la cola, para su jornada. */
export async function encolarFoto(p: { momento: Momento; jornadaId: string; foto: Blob }): Promise<string> {
  const payload: PayloadFoto = { momento: p.momento, jornadaId: p.jornadaId, bytes: await p.foto.arrayBuffer() };
  return enqueue("foto", payload);
}

/** Desde cuántos intentos con respuesta la pantalla dice por qué no sube. */
export const INTENTOS_PARA_AVISAR = 3;

/**
 * Por qué no sube lo más viejo de la cola, si ya lleva varios intentos con
 * respuesta del servidor (una sesión vencida, por ejemplo). Si no, `null`.
 */
export async function porQueNoSube(): Promise<string | null> {
  const atorado = (await ordenados()).find((i) => vivo(i) && i.attempts >= INTENTOS_PARA_AVISAR && i.error);
  return atorado?.error ?? null;
}

/** Cuántos registros y cuántas fotos faltan por mandar. */
export async function contarCola(): Promise<{ registros: number; fotos: number }> {
  const items = (await getAllItems()).filter(vivo);
  return {
    registros: items.filter(esRegistro).length,
    fotos: items.filter((i) => i.type === "foto").length,
  };
}

export interface ErrorDeCola {
  id: string;
  mensaje: string;
}

/**
 * Lo que no se pudo mandar, para la pantalla: uno por error, con lo que se
 * detuvo con él. Se lee de IndexedDB, así que sigue ahí después de recargar.
 */
export async function erroresDeCola(): Promise<ErrorDeCola[]> {
  const items = (await getAllItems()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return items
    .filter((i) => i.status === "error" && !i.dependeDe)
    .map((i) => {
      const detenidos = items.filter((o) => o.dependeDe === i.id);
      const con = cuantos({
        registros: detenidos.filter(esRegistro).length,
        fotos: detenidos.filter((o) => o.type === "foto").length,
      });
      const mensaje = i.error ?? QUE[i.type] ?? "Algo no se pudo mandar";
      return { id: i.id, mensaje: con ? `${mensaje} Con él se quedaron sin subir ${con}.` : mensaje };
    });
}

/** La persona ya lo vio: se quita el error, con lo que había detenido. */
export async function cerrarErrorDeCola(id: string): Promise<void> {
  for (const i of await getAllItems()) {
    if (i.id === id || i.dependeDe === id) await removeItem(i.id);
  }
  avisar(EVENTO_COLA);
}

/** Si el id es el de un check-in que sigue en la cola: todavía no existe en el servidor. */
export async function esJornadaEnCola(jornadaId: string): Promise<boolean> {
  return (await getAllItems()).some((i) => i.type === "checkin" && i.id === jornadaId);
}

// ── Registrar con señal, o dejarlo en la cola ─────────────────────────────────

type Enviar = (url: string, init: RequestInit) => Promise<Response>;
const DE_VERDAD: Enviar = (url, init) => fetch(url, init);

/** Solo si el navegador dice que no hay red; sin `navigator` (pruebas) se intenta. */
const sinSenal = () => typeof navigator !== "undefined" && navigator.onLine === false;

const pedido = (method: string, cuerpo: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(cuerpo),
});

const leer = async (r: Response): Promise<Record<string, unknown>> =>
  ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

/** Sin red, el servidor caído, la sesión vencida, demasiadas peticiones: vale volver a intentar. */
const seReintenta = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500;

const textoDe = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** El servidor confirmó el cierre: su respuesta trae la jornada o la duración. */
const cierreConfirmado = (c: Record<string, unknown>) =>
  typeof c.jornadaId === "string" || typeof c.duracionMinutos === "number";
const conPunto = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

/**
 * El check-in. Con señal va directo; sin ella, o si la red o el servidor
 * fallan, queda en la cola y se manda solo. Un rechazo del servidor (sin
 * acceso al proyecto, una jornada ya abierta) se lanza, para que la pantalla
 * lo diga: eso no se arregla esperando.
 */
export async function registrarCheckin(
  payload: PayloadCheckin,
  enviar: Enviar = DE_VERDAD,
): Promise<{ jornadaId: string; enCola: boolean }> {
  const aLaCola = async () => ({ jornadaId: await enqueue("checkin", payload), enCola: true });
  if (sinSenal()) return aLaCola();
  let r: Response;
  try {
    r = await enviar("/api/jornada", pedido("POST", payload));
  } catch {
    return aLaCola();
  }
  const cuerpo = await leer(r);
  if (r.ok && typeof cuerpo.jornadaId === "string") return { jornadaId: cuerpo.jornadaId, enCola: false };
  // Un 2xx sin su jornada no vino del servidor (un portal cautivo): a la cola.
  if (r.ok || seReintenta(r.status)) return aLaCola();
  throw new Error(textoDe(cuerpo.error) ?? "Error al registrar el check-in");
}

/**
 * El check-out. Si su check-in sigue en la cola, el cierre también espera
 * ahí: el servidor todavía no conoce esa jornada.
 */
export async function registrarCheckout(
  payload: PayloadCheckout,
  enviar: Enviar = DE_VERDAD,
): Promise<{ duracionMinutos: number | null; enCola: boolean }> {
  const aLaCola = async () => {
    await enqueue("checkout", payload);
    return { duracionMinutos: null, enCola: true };
  };
  if (sinSenal() || (await esJornadaEnCola(payload.jornadaId))) return aLaCola();
  let r: Response;
  try {
    r = await enviar(
      `/api/jornada/${encodeURIComponent(payload.jornadaId)}`,
      pedido("PATCH", { checkOut: payload.checkOut }),
    );
  } catch {
    return aLaCola();
  }
  const cuerpo = await leer(r);
  if (r.ok && cierreConfirmado(cuerpo)) {
    return {
      duracionMinutos: typeof cuerpo.duracionMinutos === "number" ? cuerpo.duracionMinutos : null,
      enCola: false,
    };
  }
  // Un 2xx que no confirma el cierre no vino del servidor: a la cola.
  if (r.ok || seReintenta(r.status)) return aLaCola();
  throw new Error(textoDe(cuerpo.error) ?? "Error al registrar el check-out");
}

// ── Mandar la cola ────────────────────────────────────────────────────────────

export interface ResultadoDeCola {
  /** Lo que se mandó en esta pasada. */
  enviados: number;
  /** Lo que sigue en la cola por mandar (sin los errores). */
  pendientes: number;
  /** Lo que en esta pasada no se pudo mandar, dicho para la persona. Queda guardado como error. */
  errores: string[];
}

type Paso =
  | { tipo: "hecho"; jornadaId?: string }
  | { tipo: "esperar" }
  /** No hubo red: no cuenta como intento. */
  | { tipo: "sinRed" }
  /** Algo contestó y pidió volver a intentar: cuenta, y espera más cada vez. */
  | { tipo: "reintentar"; motivo: string }
  | { tipo: "descartar"; motivo: string };

/** Un 2xx (o un 409) sin el JSON del servidor. */
const DEL_PORTAL: Paso = {
  tipo: "reintentar",
  motivo: "La red contestó, pero no el servidor (¿un wifi que pide aceptar términos?)",
};

/** Lo que dice una respuesta que no fue un éxito ni un caso especial. */
function segunLaRespuesta(r: Response, cuerpo: Record<string, unknown>): Paso {
  // «Actualiza la aplicación»: lo guardado no tiene nada malo; cuando la app
  // se actualice, la versión nueva lo manda bien.
  if (cuerpo.actualizar === true) {
    return { tipo: "reintentar", motivo: textoDe(cuerpo.error) ?? "Actualiza la aplicación (cierra y vuelve a abrirla)" };
  }
  if (r.status === 401) return { tipo: "reintentar", motivo: "Tu sesión venció: sal y vuelve a entrar a la app" };
  if (seReintenta(r.status)) return { tipo: "reintentar", motivo: `El servidor no contestó bien (${r.status})` };
  return { tipo: "descartar", motivo: textoDe(cuerpo.error) ?? `El servidor lo rechazó (${r.status})` };
}

async function mandarCheckin(item: SyncQueueItem, enviar: Enviar): Promise<Paso> {
  let r: Response;
  try {
    r = await enviar("/api/jornada", pedido("POST", item.payload));
  } catch {
    return { tipo: "sinRed" };
  }
  const cuerpo = await leer(r);
  if (r.ok && typeof cuerpo.jornadaId === "string") return { tipo: "hecho", jornadaId: cuerpo.jornadaId };
  // Un 2xx sin su jornada no vino del servidor (un portal cautivo).
  if (r.ok) return DEL_PORTAL;
  // Ya había entrado y la respuesta se perdió: el servidor dice cuál está
  // abierta, y esa es. Volver a crearla sería una jornada repetida. Pero
  // solo si es del mismo proyecto: una abierta en otro no es este check-in,
  // y adoptarla pondría su salida y sus fotos en la jornada equivocada.
  if (r.status === 409 && typeof cuerpo.jornadaId === "string") {
    if (cuerpo.proyectoId === (item.payload as PayloadCheckin).proyectoId) {
      return { tipo: "hecho", jornadaId: cuerpo.jornadaId };
    }
    return {
      tipo: "descartar",
      motivo: "Ya tenías abierta una jornada en otro proyecto. Ciérrala y vuelve a registrar este check-in",
    };
  }
  return segunLaRespuesta(r, cuerpo);
}

async function mandarCheckout(item: SyncQueueItem, enviar: Enviar): Promise<Paso> {
  const { jornadaId, checkOut } = item.payload as PayloadCheckout;
  let r: Response;
  try {
    r = await enviar(`/api/jornada/${encodeURIComponent(jornadaId)}`, pedido("PATCH", { checkOut }));
  } catch {
    return { tipo: "sinRed" };
  }
  const cuerpo = await leer(r);
  if (r.ok && cierreConfirmado(cuerpo)) return { tipo: "hecho" };
  // Ya estaba cerrada: este mismo cierre entró antes. Solo si lo dice el
  // servidor, con su JSON.
  if (r.status === 409 && textoDe(cuerpo.error)) return { tipo: "hecho" };
  // Un 2xx (o un 409) que no es del servidor: un portal cautivo.
  if (r.ok || r.status === 409) return DEL_PORTAL;
  return segunLaRespuesta(r, cuerpo);
}

async function mandarFoto(item: SyncQueueItem, enviar: Enviar): Promise<Paso> {
  const { momento, jornadaId, bytes } = item.payload as PayloadFoto;
  let r: Response;
  try {
    r = await enviar(
      "/api/upload",
      pedido("POST", { tipo: momento, jornadaId, base64: bytesABase64(new Uint8Array(bytes)) }),
    );
  } catch {
    return { tipo: "sinRed" };
  }
  const cuerpo = await leer(r);
  if (r.ok && typeof cuerpo.driveFileId === "string") return { tipo: "hecho" };
  // Un 2xx sin la foto guardada no vino del servidor: un portal cautivo.
  if (r.ok) return DEL_PORTAL;
  // La jornada sigue abierta (su cierre no ha entrado): la foto de salida espera.
  if (r.status === 409) return { tipo: "esperar" };
  return segunLaRespuesta(r, cuerpo);
}

const QUE: Record<string, string> = {
  checkin: "Un check-in hecho sin señal no se pudo registrar",
  checkout: "Un check-out hecho sin señal no se pudo registrar",
  foto: "Una foto no se pudo subir",
};

const ordenados = async () =>
  (await getAllItems()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const jornadaDe = (item: SyncQueueItem) => (item.payload as { jornadaId?: string } | null)?.jornadaId;

/**
 * El check-in entró: a lo que lo esperaba se le pone el id del servidor, y
 * después se quita de la cola. En ese orden: si la app se cierra entre los
 * dos pasos, el reintento recibe 409 con el mismo id y no pasa nada.
 */
async function resolverJornada(deCola: string, delServidor: string): Promise<void> {
  for (const item of await getAllItems()) {
    if (item.id !== deCola && jornadaDe(item) === deCola) {
      await updateItem(item.id, { payload: { ...(item.payload as object), jornadaId: delServidor } });
    }
  }
  await removeItem(deCola);
  try {
    cambiarJornadaLocal(deCola, delServidor);
  } catch {
    // Sin almacenamiento local (pruebas, modo privado): no hay nada que cambiar.
  }
  avisar(EVENTO_JORNADA, { deCola, delServidor });
}

/** Si `otro` ya no se puede mandar porque `raiz` no se pudo. */
function dependeDe(otro: SyncQueueItem, raiz: SyncQueueItem): boolean {
  if (otro.id === raiz.id) return false;
  // Lo que esperaba el id de este check-in ya nunca lo va a tener.
  if (raiz.type === "checkin") return jornadaDe(otro) === raiz.id;
  // Sin cierre, la foto de salida no tiene dónde ponerse.
  if (raiz.type === "checkout") {
    return otro.type === "foto" && (otro.payload as PayloadFoto).momento === "checkout" && jornadaDe(otro) === jornadaDe(raiz);
  }
  return false;
}

/**
 * Detiene lo que depende de un error: de `raiz`, o de todos los que haya.
 * También lo que llegó después, como el check-out de un check-in que ya
 * había fallado.
 */
async function detenerDependientes(raiz?: SyncQueueItem): Promise<void> {
  const items = await getAllItems();
  const raices = raiz ? [raiz] : items.filter((i) => i.status === "error" && !i.dependeDe);
  for (const r of raices) {
    for (const otro of items) {
      if (vivo(otro) && dependeDe(otro, r)) await updateItem(otro.id, { status: "error", dependeDe: r.id });
    }
  }
}

/**
 * Lo que no se puede mandar **no se borra**: queda como error, con su motivo,
 * y lo que depende de ello se detiene con él. Se quita cuando la persona lo
 * cierra (`cerrarErrorDeCola`).
 */
async function marcarError(item: SyncQueueItem, motivo: string, resultado: ResultadoDeCola): Promise<void> {
  const mensaje = `${QUE[item.type] ?? "Algo no se pudo mandar"}: ${conPunto(motivo)}`;
  await updateItem(item.id, { status: "error", error: mensaje });
  await detenerDependientes({ ...item, status: "error" });
  resultado.errores.push(mensaje);
}

/** La primera espera tras un intento con respuesta; se dobla en cada uno. */
export const ESPERA_INICIAL_MS = 60_000;
/** La espera no pasa de aquí: lo de la cola se sigue intentando, sin tirarlo. */
export const ESPERA_MAXIMA_MS = 30 * 60_000;

/** Cuánto esperar después del intento número `intentos` (1, 2, 3…). */
export function esperaTras(intentos: number): number {
  return Math.min(ESPERA_INICIAL_MS * 2 ** Math.max(intentos - 1, 0), ESPERA_MAXIMA_MS);
}

/** Contestaron, pero hay que volver a intentar: un intento más, y espera más. */
async function posponer(item: SyncQueueItem, motivo: string, ahora: number): Promise<void> {
  const intentos = (item.attempts ?? 0) + 1;
  await updateItem(item.id, {
    attempts: intentos,
    error: conPunto(motivo),
    proximoIntento: new Date(ahora + esperaTras(intentos)).toISOString(),
  });
}

/** Un paso que no salió: sin red o con respuesta, la pasada para aquí. */
async function noSalio(item: SyncQueueItem, paso: Paso, ahora: number): Promise<boolean> {
  if (paso.tipo === "reintentar") await posponer(item, paso.motivo, ahora);
  return paso.tipo === "reintentar" || paso.tipo === "sinRed";
}

async function pasada(enviar: Enviar, forzar: boolean): Promise<ResultadoDeCola> {
  const ahora = Date.now();
  /** Lo que se puede mandar ya: no es error y ya pasó su espera (o se fuerza). */
  const toca = (i: SyncQueueItem) =>
    vivo(i) && (forzar || !i.proximoIntento || Date.parse(i.proximoIntento) <= ahora);
  const resultado: ResultadoDeCola = { enviados: 0, pendientes: 0, errores: [] };
  // La pantalla lee los errores de IndexedDB al oír EVENTO_COLA.
  const terminar = async () => {
    resultado.pendientes = (await getAllItems()).filter(vivo).length;
    avisar(EVENTO_COLA);
    return resultado;
  };

  await detenerDependientes();

  // 1. Los check-in: dan el id que lo demás necesita.
  for (const item of (await ordenados()).filter((i) => i.type === "checkin" && toca(i))) {
    const paso = await mandarCheckin(item, enviar);
    if (await noSalio(item, paso, ahora)) return terminar();
    if (paso.tipo === "hecho" && paso.jornadaId) {
      await resolverJornada(item.id, paso.jornadaId);
      resultado.enviados++;
    } else if (paso.tipo === "descartar") {
      await marcarError(item, paso.motivo, resultado);
    }
  }

  // Lo que sigue esperando un check-in de la cola no se puede mandar todavía.
  let todo = await ordenados();
  const sinId = new Set(todo.filter((i) => i.type === "checkin").map((i) => i.id));

  // 2. Los check-out.
  for (const item of todo.filter((i) => i.type === "checkout" && toca(i))) {
    if (sinId.has(jornadaDe(item) ?? "")) continue;
    const paso = await mandarCheckout(item, enviar);
    if (await noSalio(item, paso, ahora)) return terminar();
    if (paso.tipo === "hecho") {
      await removeItem(item.id);
      resultado.enviados++;
    } else if (paso.tipo === "descartar") {
      await marcarError(item, paso.motivo, resultado);
    }
  }

  // 3. Las fotos. Lo que espera un check-in se vuelve a calcular con lo que
  // hay ahora: si mientras tanto se registró uno sin señal, su foto lleva el
  // id de la cola, y mandarla daría 404 y se perdería. Un cierre que siga en
  // la cola es de uno de esos, así que su foto también se salta; y si la
  // jornada sigue abierta por otra razón, el servidor contesta 409 y espera.
  todo = await ordenados();
  const sinIdAhora = new Set(todo.filter((i) => i.type === "checkin").map((i) => i.id));
  // Lo detenido por un error ya trae `status: "error"` y no entra.
  for (const item of todo.filter((i) => i.type === "foto" && toca(i))) {
    if (sinIdAhora.has(jornadaDe(item) ?? "")) continue;
    const paso = await mandarFoto(item, enviar);
    if (await noSalio(item, paso, ahora)) return terminar();
    if (paso.tipo === "hecho") {
      await removeItem(item.id);
      resultado.enviados++;
    } else if (paso.tipo === "descartar") {
      await marcarError(item, paso.motivo, resultado);
    }
  }

  return terminar();
}

const VACIO: ResultadoDeCola = { enviados: 0, pendientes: 0, errores: [] };

/** Una sola pasada a la vez entre pestañas. Si otra la tiene, esta no hace nada. */
async function conCandado(fn: () => Promise<ResultadoDeCola>): Promise<ResultadoDeCola> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return fn();
  return locks.request("proyinstelec:cola-campo", { ifAvailable: true }, (candado) =>
    candado ? fn() : { ...VACIO },
  );
}

let enCurso: Promise<ResultadoDeCola> | null = null;
let otraVez = false;
let forzarLaSiguiente = false;

/**
 * Manda lo que haya en la cola. Si ya hay una pasada en curso en esta
 * pestaña, no empieza otra: se une a ella, y al terminar da una vuelta más
 * por si llegó algo mientras tanto.
 *
 * `forzar`: manda también lo que está esperando tras un intento fallido.
 * Para cuando algo cambió de verdad —volvió la señal, se abrió la app (y
 * con ello, quizá, se volvió a entrar)—, no para el reloj.
 */
export function procesarCola(
  enviar: Enviar = DE_VERDAD,
  opciones: { forzar?: boolean } = {},
): Promise<ResultadoDeCola> {
  if (enCurso) {
    otraVez = true;
    forzarLaSiguiente ||= opciones.forzar === true;
    return enCurso;
  }
  forzarLaSiguiente = opciones.forzar === true;
  enCurso = (async () => {
    let resultado: ResultadoDeCola;
    do {
      otraVez = false;
      const forzar = forzarLaSiguiente;
      forzarLaSiguiente = false;
      resultado = await conCandado(() => pasada(enviar, forzar));
    } while (otraVez);
    return resultado;
  })().finally(() => {
    enCurso = null;
  });
  return enCurso;
}
