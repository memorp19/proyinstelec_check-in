/**
 * La cola de la app de campo, contra un servidor falso que se porta como las
 * rutas de verdad: `/api/jornada` adopta la jornada abierta (409), el cierre
 * repetido da 409, y `/api/upload` pone cada foto una sola vez y la de salida
 * solo con la jornada cerrada.
 *
 * IndexedDB es el de `fake-indexeddb` (vitest.setup.ts). Todos los datos son
 * inventados.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { _cerrarDB, _resetDB, getAllItems } from "@/src/lib/idb";
import {
  ESPERA_INICIAL_MS,
  ESPERA_MAXIMA_MS,
  EVENTO_COLA,
  EVENTO_JORNADA,
  cerrarErrorDeCola,
  contarCola,
  erroresDeCola,
  esperaTras,
  porQueNoSube,
  encolarFoto,
  enqueue,
  esJornadaEnCola,
  faltanPorSubir,
  procesarCola,
  registrarCheckin,
  registrarCheckout,
  type PayloadCheckin,
} from "@/src/lib/sync-queue";

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });

/** Lo que contesta el wifi de una obra o de un hotel antes de dejar pasar: 200 con HTML. */
const paginaDelPortal = (status = 200) =>
  new Response("<html><body>Acepta los términos para navegar</body></html>", {
    status,
    headers: { "Content-Type": "text/html" },
  });

/** Un servidor con estado: jornadas, fotos en "Drive" y lo que se le pidió. */
function servidorFalso() {
  const jornadas = new Map<
    string,
    { abierta: boolean; proyectoId: string; fotos: Partial<Record<"checkin" | "checkout", string>> }
  >();
  const llamadas: Array<{ url: string; metodo: string; cuerpo: Record<string, unknown> }> = [];
  const estado = {
    /** Lo que pasa en el teléfono mientras el servidor atiende un cierre. */
    alCerrar: null as null | (() => Promise<void>),
    sinRed: false,
    /** La siguiente petición llega y se procesa, pero la respuesta se pierde. */
    perderRespuesta: false,
    /** Un portal cautivo: a todo contesta 200 con su página, y nada llega al servidor. */
    portal: false,
    /** Respuestas forzadas por ruta, para los rechazos. */
    forzar: new Map<string, () => Response>(),
    subidasADrive: 0,
  };
  let siguiente = 1;

  const responder = (url: string, metodo: string, cuerpo: Record<string, unknown>): Response => {
    const forzada = estado.forzar.get(`${metodo} ${url}`);
    if (forzada) return forzada();

    if (metodo === "POST" && url === "/api/jornada") {
      // Como getOpenJornada: con una abierta, 409 con su id y su proyecto.
      const abierta = [...jornadas].find(([, j]) => j.abierta);
      if (abierta) {
        return json(
          { error: "Ya tienes una jornada abierta", jornadaId: abierta[0], proyectoId: abierta[1].proyectoId },
          409,
        );
      }
      const id = `j-${siguiente++}`;
      jornadas.set(id, { abierta: true, proyectoId: String(cuerpo.proyectoId), fotos: {} });
      return json({ jornadaId: id }, 201);
    }
    const cierre = url.match(/^\/api\/jornada\/(.+)$/);
    if (metodo === "PATCH" && cierre) {
      const j = jornadas.get(decodeURIComponent(cierre[1]));
      if (!j) return json({ error: "Jornada no encontrada" }, 404);
      if (!j.abierta) return json({ error: "La jornada ya fue cerrada" }, 409);
      j.abierta = false;
      return json({ jornadaId: cierre[1], duracionMinutos: 480 });
    }
    if (metodo === "POST" && url === "/api/upload") {
      const momento = cuerpo.tipo as "checkin" | "checkout";
      const j = jornadas.get(String(cuerpo.jornadaId));
      if (!j) return json({ error: "Jornada no encontrada" }, 404);
      if (momento === "checkout" && j.abierta) return json({ error: "La jornada sigue abierta" }, 409);
      const ya = j.fotos[momento];
      if (ya) return json({ driveFileId: ya, webViewLink: "", hash: "", yaEstaba: true });
      estado.subidasADrive++;
      j.fotos[momento] = `f-${estado.subidasADrive}`;
      return json({ driveFileId: j.fotos[momento], webViewLink: "", hash: "" });
    }
    return json({ error: "Ruta desconocida" }, 404);
  };

  const enviar = vi.fn(async (url: string, init: RequestInit) => {
    const cuerpo = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const metodo = init.method ?? "GET";
    llamadas.push({ url, metodo, cuerpo });
    if (estado.sinRed) throw new TypeError("Failed to fetch");
    if (estado.portal) return paginaDelPortal();
    const r = responder(url, metodo, cuerpo);
    if (metodo === "PATCH" && estado.alCerrar) {
      const hacer = estado.alCerrar;
      estado.alCerrar = null;
      await hacer();
    }
    if (estado.perderRespuesta) {
      estado.perderRespuesta = false;
      throw new TypeError("Failed to fetch");
    }
    return r;
  });

  return { enviar, jornadas, llamadas, estado };
}

const CHECKIN: PayloadCheckin = {
  proyectoId: "p-1",
  checkIn: { timestamp: "2026-11-26T14:00:00.000Z", lat: 19.4, lng: -99.1, precision: 10 },
};
const CHECKOUT = { timestamp: "2026-11-26T23:30:00.000Z", lat: 19.4, lng: -99.1, precision: 10 };
const FOTO = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: "image/jpeg" });

let srv: ReturnType<typeof servidorFalso>;
beforeEach(async () => {
  await _resetDB();
  srv = servidorFalso();
});
afterEach(() => vi.useRealTimers());

/** Adelanta el reloj. Solo `Date`: el IndexedDB falso sigue con sus timers. */
function adelantar(ms: number) {
  const ahora = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ahora + ms);
}
afterEach(() => vi.unstubAllGlobals());

/** Un día entero sin señal: check-in, su foto, check-out y su foto, todo a la cola. */
async function diaSinSenal() {
  srv.estado.sinRed = true;
  const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
  await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
  await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
  await encolarFoto({ momento: "checkout", jornadaId, foto: FOTO() });
  srv.estado.sinRed = false;
  return jornadaId;
}

describe("registrar con señal, o dejarlo en la cola", () => {
  it("con señal, el check-in va directo y no deja nada en la cola", async () => {
    expect(await registrarCheckin(CHECKIN, srv.enviar)).toEqual({ jornadaId: "j-1", enCola: false });
    expect(await getAllItems()).toEqual([]);
  });

  it.each([
    ["sin red", () => { srv.estado.sinRed = true; }],
    ["con el servidor caído (500)", () => { srv.estado.forzar.set("POST /api/jornada", () => json({}, 500)); }],
  ])("%s, el check-in queda en la cola con su id", async (_caso, preparar) => {
    preparar();

    const r = await registrarCheckin(CHECKIN, srv.enviar);

    expect(r.enCola).toBe(true);
    expect(await esJornadaEnCola(r.jornadaId)).toBe(true);
  });

  // Eso no se arregla esperando: la pantalla tiene que decirlo.
  it("un rechazo del servidor se dice, y no se encola", async () => {
    srv.estado.forzar.set("POST /api/jornada", () => json({ error: "No tienes acceso a este proyecto" }, 403));

    await expect(registrarCheckin(CHECKIN, srv.enviar)).rejects.toThrow("No tienes acceso a este proyecto");
    expect(await getAllItems()).toEqual([]);
  });

  it("el check-out de un check-in que sigue en la cola espera ahí, sin preguntar al servidor", async () => {
    srv.estado.sinRed = true;
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    srv.estado.sinRed = false;
    srv.enviar.mockClear();

    expect(await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar)).toEqual({
      duracionMinutos: null,
      enCola: true,
    });
    expect(srv.enviar).not.toHaveBeenCalled();
  });

  it("con señal, el check-out va directo y da la duración", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);

    expect(await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar)).toEqual({
      duracionMinutos: 480,
      enCola: false,
    });
  });
});

describe("procesarCola", () => {
  it("un día sin señal: al volver se manda todo, en orden, y la cola queda vacía", async () => {
    await diaSinSenal();
    expect(await contarCola()).toEqual({ registros: 2, fotos: 2 });
    srv.llamadas.length = 0;

    const r = await procesarCola(srv.enviar);

    expect(r).toEqual({ enviados: 4, pendientes: 0, errores: [] });
    expect(srv.llamadas.map((l) => `${l.metodo} ${l.url} ${l.cuerpo.tipo ?? ""}`.trim())).toEqual([
      "POST /api/jornada",
      "PATCH /api/jornada/j-1",
      "POST /api/upload checkin",
      "POST /api/upload checkout",
    ]);
    // Con el id del servidor, no el de la cola.
    expect(srv.llamadas[2].cuerpo.jornadaId).toBe("j-1");
    expect(srv.jornadas.get("j-1")).toEqual({ abierta: false, proyectoId: "p-1", fotos: { checkin: "f-1", checkout: "f-2" } });
    expect(await contarCola()).toEqual({ registros: 0, fotos: 0 });
  });

  it("sin señal no pierde nada, por más veces que lo intente", async () => {
    await diaSinSenal();
    srv.estado.sinRed = true;

    for (let i = 0; i < 6; i++) await procesarCola(srv.enviar);

    expect(await contarCola()).toEqual({ registros: 2, fotos: 2 });
    srv.estado.sinRed = false;
    expect((await procesarCola(srv.enviar)).pendientes).toBe(0);
  });

  // El POST entró, pero la respuesta se perdió: reintentarlo no puede crear otra.
  it("sin jornadas repetidas: si la respuesta del check-in se perdió, adopta la que quedó abierta", async () => {
    await diaSinSenal();
    srv.estado.perderRespuesta = true;

    await procesarCola(srv.enviar); // entró, pero no se enteró
    await procesarCola(srv.enviar);

    expect([...srv.jornadas.keys()]).toEqual(["j-1"]);
    expect(srv.jornadas.get("j-1")?.fotos).toEqual({ checkin: "f-1", checkout: "f-2" });
    expect(await contarCola()).toEqual({ registros: 0, fotos: 0 });
  });

  // Una jornada abierta en otro proyecto no es la de este check-in: adoptarla
  // ponía la salida y las fotos de aquí en la jornada de allá.
  it("una jornada abierta en otro proyecto no se adopta: queda como error a la vista", async () => {
    await registrarCheckin({ ...CHECKIN, proyectoId: "p-otro" }, srv.enviar);
    const jornadaId = await diaSinSenal();

    const r = await procesarCola(srv.enviar);

    const mensaje =
      "Un check-in hecho sin señal no se pudo registrar: Ya tenías abierta una jornada en otro proyecto. " +
      "Ciérrala y vuelve a registrar este check-in.";
    expect(r.errores).toEqual([mensaje]);
    expect(srv.jornadas.get("j-1")).toMatchObject({ abierta: true, proyectoId: "p-otro", fotos: {} });
    expect(srv.llamadas.filter((l) => l.metodo === "PATCH")).toEqual([]);
    expect(await erroresDeCola()).toEqual([
      { id: jornadaId, mensaje: `${mensaje} Con él se quedaron sin subir 1 registro y 2 fotos.` },
    ]);
  });

  it("sin fotos repetidas: si la respuesta de la subida se perdió, el reintento no sube otra", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
    srv.estado.perderRespuesta = true;

    await procesarCola(srv.enviar);
    await procesarCola(srv.enviar);

    expect(srv.estado.subidasADrive).toBe(1);
    expect(await contarCola()).toEqual({ registros: 0, fotos: 0 });
  });

  it("un cierre que ya había entrado cuenta como hecho", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    srv.estado.sinRed = true;
    await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
    srv.estado.sinRed = false;
    srv.jornadas.get(jornadaId)!.abierta = false; // entró por otro lado

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 0, errores: [] });
  });

  it("la foto de salida espera mientras la jornada siga abierta", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    await encolarFoto({ momento: "checkout", jornadaId, foto: FOTO() });

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 1, errores: [] });
    expect(await contarCola()).toEqual({ registros: 0, fotos: 1 });
  });

  // Si mientras la cola se manda se hace otro check-in sin señal, su foto
  // lleva el id de la cola: mandarla ahora daría 404 y se perdería.
  it("la foto de un check-in que llegó a media pasada espera a su check-in", async () => {
    await diaSinSenal();
    srv.estado.alCerrar = async () => {
      srv.estado.sinRed = true;
      const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
      await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
      srv.estado.sinRed = false;
    };

    expect(await procesarCola(srv.enviar)).toMatchObject({ errores: [] });
    expect(await contarCola()).toEqual({ registros: 1, fotos: 1 });

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 0, errores: [] });
    expect(srv.jornadas.get("j-2")?.fotos).toEqual({ checkin: "f-3" });
  });

  // Safari anterior a 15.4 no tiene Web Locks: queda la bandera de la pestaña.
  it("sin Web Locks, dos pasadas a la vez en la misma pestaña no mandan nada dos veces", async () => {
    vi.stubGlobal("navigator", {});
    await diaSinSenal();
    srv.llamadas.length = 0;

    await Promise.all([procesarCola(srv.enviar), procesarCola(srv.enviar)]);

    expect(srv.llamadas.filter((l) => l.metodo === "POST" && l.url === "/api/jornada")).toHaveLength(1);
    expect(srv.llamadas.filter((l) => l.url === "/api/upload")).toHaveLength(2);
  });

  it("si otra pestaña tiene el candado, esta no manda nada", async () => {
    await diaSinSenal();
    srv.llamadas.length = 0;
    vi.stubGlobal("navigator", {
      locks: { request: (_n: string, _o: unknown, fn: (candado: null) => unknown) => Promise.resolve(fn(null)) },
    });

    await procesarCola(srv.enviar);

    expect(srv.llamadas).toEqual([]);
    expect(await contarCola()).toEqual({ registros: 2, fotos: 2 });
  });

  it("dos pasadas a la vez no mandan nada dos veces", async () => {
    await diaSinSenal();
    srv.llamadas.length = 0;

    await Promise.all([procesarCola(srv.enviar), procesarCola(srv.enviar)]);

    const veces = (metodo: string, url: string) =>
      srv.llamadas.filter((l) => l.metodo === metodo && l.url === url).length;
    expect(veces("POST", "/api/jornada")).toBe(1);
    expect(veces("PATCH", "/api/jornada/j-1")).toBe(1);
    expect(veces("POST", "/api/upload")).toBe(2);
    expect([...srv.jornadas.keys()]).toEqual(["j-1"]);
  });

  // Borrarlo era perder el día sin que nadie se enterara: se queda en el
  // teléfono como error hasta que la persona lo cierra.
  describe("lo que no se arregla solo", () => {
    const RECHAZO = "Un check-in hecho sin señal no se pudo registrar: No tienes acceso a este proyecto.";
    const rechazarCheckin = () =>
      srv.estado.forzar.set("POST /api/jornada", () => json({ error: "No tienes acceso a este proyecto" }, 403));

    it("un check-in rechazado no se borra: queda como error, con lo que dependía de él detenido", async () => {
      const jornadaId = await diaSinSenal();
      rechazarCheckin();

      const r = await procesarCola(srv.enviar);

      expect(r.errores).toEqual([RECHAZO]);
      expect(r.pendientes).toBe(0);
      expect(await contarCola()).toEqual({ registros: 0, fotos: 0 });
      const items = await getAllItems();
      expect(items).toHaveLength(4);
      expect(items.every((i) => i.status === "error")).toBe(true);
      expect(items.find((i) => i.id === jornadaId)).toMatchObject({ error: RECHAZO });
      expect(items.filter((i) => i.dependeDe === jornadaId)).toHaveLength(3);
      expect(await erroresDeCola()).toEqual([
        { id: jornadaId, mensaje: `${RECHAZO} Con él se quedaron sin subir 1 registro y 2 fotos.` },
      ]);
    });

    it("sigue a la vista después de recargar la app", async () => {
      const jornadaId = await diaSinSenal();
      rechazarCheckin();
      await procesarCola(srv.enviar);

      // Recargar: se pierde la conexión y todo lo que había en memoria.
      _cerrarDB();
      vi.resetModules();
      const recargada = await import("@/src/lib/sync-queue");
      try {
        expect(await recargada.erroresDeCola()).toEqual([
          { id: jornadaId, mensaje: `${RECHAZO} Con él se quedaron sin subir 1 registro y 2 fotos.` },
        ]);
      } finally {
        (await import("@/src/lib/idb"))._cerrarDB();
      }
    });

    it("no se vuelve a mandar en las pasadas siguientes", async () => {
      await diaSinSenal();
      rechazarCheckin();
      await procesarCola(srv.enviar);
      srv.estado.forzar.clear();
      srv.llamadas.length = 0;

      expect(await procesarCola(srv.enviar)).toEqual({ enviados: 0, pendientes: 0, errores: [] });
      expect(srv.llamadas).toEqual([]);
      expect(await erroresDeCola()).toHaveLength(1);
    });

    it("lo que se registra después para ese check-in también se detiene con él", async () => {
      srv.estado.sinRed = true;
      const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
      srv.estado.sinRed = false;
      rechazarCheckin();
      await procesarCola(srv.enviar);
      srv.estado.forzar.clear();

      await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
      await encolarFoto({ momento: "checkout", jornadaId, foto: FOTO() });
      srv.llamadas.length = 0;

      expect(await procesarCola(srv.enviar)).toMatchObject({ enviados: 0, pendientes: 0 });
      expect(srv.llamadas).toEqual([]);
      expect((await erroresDeCola())[0].mensaje).toBe(`${RECHAZO} Con él se quedaron sin subir 1 registro y 1 foto.`);
    });

    it("al cerrarlo se quita, con lo que había detenido, y la pantalla se entera", async () => {
      const jornadaId = await diaSinSenal();
      rechazarCheckin();
      await procesarCola(srv.enviar);
      const pantalla = new EventTarget();
      vi.stubGlobal("window", pantalla);
      const avisos = vi.fn();
      pantalla.addEventListener(EVENTO_COLA, avisos);

      await cerrarErrorDeCola(jornadaId);

      expect(await getAllItems()).toEqual([]);
      expect(await erroresDeCola()).toEqual([]);
      expect(avisos).toHaveBeenCalled();
    });

    it("una foto que no es foto queda como error y se avisa; lo demás sigue", async () => {
      await diaSinSenal();
      let primera = true;
      srv.estado.forzar.set("POST /api/upload", () => {
        if (!primera) {
          srv.estado.forzar.delete("POST /api/upload");
          return json({ driveFileId: "f-x", webViewLink: "", hash: "" });
        }
        primera = false;
        return json({ error: "La foto tiene que ser JPEG, PNG o WebP." }, 415);
      });

      const r = await procesarCola(srv.enviar);

      expect(r.errores).toEqual(["Una foto no se pudo subir: La foto tiene que ser JPEG, PNG o WebP."]);
      expect(r.pendientes).toBe(0);
      expect(await erroresDeCola()).toEqual([
        { id: expect.any(String), mensaje: "Una foto no se pudo subir: La foto tiene que ser JPEG, PNG o WebP." },
      ]);
    });

    // Lo guardado está bien: cuando la app se actualice, la versión nueva lo manda.
    it("«actualiza la aplicación» no tira nada", async () => {
      const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
      await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
      srv.estado.forzar.set("POST /api/upload", () =>
        json({ error: "Actualiza la aplicación (cierra y vuelve a abrirla).", actualizar: true }, 400),
      );

      expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 1, errores: [] });
    });

    it("con la sesión vencida (401) espera, no tira nada", async () => {
      await diaSinSenal();
      srv.estado.forzar.set("POST /api/jornada", () => json({ error: "No autorizado" }, 401));

      expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 4, errores: [] });
    });
  });

  // Antes una sesión vencida repetía el 401 cada minuto, para siempre.
  describe("lo que el servidor pide reintentar espera cada vez más", () => {
    const sesionVencida = () =>
      srv.estado.forzar.set("POST /api/jornada", () => json({ error: "No autorizado" }, 401));
    const checkinEnCola = async () => {
      srv.estado.sinRed = true;
      const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
      srv.estado.sinRed = false;
      return jornadaId;
    };
    const intentos = () => srv.llamadas.filter((l) => l.url === "/api/jornada").length;

    it("la espera se dobla en cada intento y no pasa de 30 minutos", () => {
      expect([1, 2, 3, 4, 5, 6, 7, 50].map((n) => esperaTras(n) / 60_000)).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
      expect(esperaTras(50)).toBe(ESPERA_MAXIMA_MS);
    });

    it("con la sesión vencida, el reloj de cada minuto no repite el 401: espera 1, 2, 4… minutos", async () => {
      const jornadaId = await checkinEnCola();
      sesionVencida();
      srv.llamadas.length = 0;

      // Lo que hace ProcesadorCola: una pasada al abrir y otra cada minuto, 3 horas.
      const minutos: number[] = [];
      for (let m = 0; m <= 180; m++) {
        if (m > 0) adelantar(60_000);
        const antes = intentos();
        await procesarCola(srv.enviar);
        if (intentos() > antes) minutos.push(m);
      }

      expect(minutos).toEqual([0, 1, 3, 7, 15, 31, 61, 91, 121, 151]);
      const item = (await getAllItems()).find((i) => i.id === jornadaId);
      expect(item).toMatchObject({ status: "pending", attempts: 10, error: "Tu sesión venció: sal y vuelve a entrar a la app." });
    });

    it("sin red no cuenta como intento ni espera", async () => {
      const jornadaId = await checkinEnCola();
      srv.estado.sinRed = true;

      await procesarCola(srv.enviar);
      await procesarCola(srv.enviar);

      expect(intentos()).toBe(3); // el directo y las dos pasadas
      const item = (await getAllItems()).find((i) => i.id === jornadaId);
      expect(item?.attempts).toBe(0);
      expect(item?.proximoIntento).toBeUndefined();
    });

    it("al abrir la app o al volver la señal se intenta ya, sin esperar", async () => {
      await checkinEnCola();
      sesionVencida();
      await procesarCola(srv.enviar);
      srv.estado.forzar.clear(); // volvió a entrar

      expect(await procesarCola(srv.enviar)).toMatchObject({ enviados: 0, pendientes: 1 });
      expect(await procesarCola(srv.enviar, { forzar: true })).toEqual({ enviados: 1, pendientes: 0, errores: [] });
    });

    it("desde el tercer intento la pantalla dice por qué no sube", async () => {
      await checkinEnCola();
      sesionVencida();
      const vistos: Array<string | null> = [];
      for (let i = 0; i < 3; i++) {
        await procesarCola(srv.enviar, { forzar: true });
        vistos.push(await porQueNoSube());
      }

      expect(vistos).toEqual([null, null, "Tu sesión venció: sal y vuelve a entrar a la app."]);
    });

    it("lo que espera no detiene lo demás que ya toca", async () => {
      const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
      await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
      srv.estado.forzar.set("POST /api/upload", () => json({}, 503));
      await procesarCola(srv.enviar);
      srv.estado.forzar.clear();

      srv.estado.sinRed = true;
      await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
      srv.estado.sinRed = false;
      const r = await procesarCola(srv.enviar);

      expect(r).toMatchObject({ enviados: 1, pendientes: 1 });
      expect(srv.jornadas.get(jornadaId)).toMatchObject({ abierta: false, fotos: {} });
    });
  });

  it("avisa a la pantalla el id del servidor del check-in que esperaba", async () => {
    const pantalla = new EventTarget();
    vi.stubGlobal("window", pantalla);
    const avisos: unknown[] = [];
    pantalla.addEventListener(EVENTO_JORNADA, (e) => avisos.push((e as CustomEvent).detail));
    const deCola = await diaSinSenal();

    await procesarCola(srv.enviar);

    expect(avisos).toEqual([{ deCola, delServidor: "j-1" }]);
  });
});

// Un portal cautivo contesta 200 con su página: nada de eso llegó al servidor.
describe("detrás de un portal cautivo (200 con HTML)", () => {
  it("el check-out de la cola no se da por hecho: se queda y entra al salir del portal", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    srv.estado.sinRed = true;
    await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
    srv.estado.sinRed = false;
    srv.estado.portal = true;

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 1, errores: [] });
    expect(srv.jornadas.get(jornadaId)?.abierta).toBe(true);

    srv.estado.portal = false;
    adelantar(ESPERA_INICIAL_MS);
    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 0, errores: [] });
    expect(srv.jornadas.get(jornadaId)?.abierta).toBe(false);
  });

  it("un 409 que no es del servidor tampoco cuenta como cierre", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    srv.estado.sinRed = true;
    await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar);
    srv.estado.sinRed = false;
    srv.estado.forzar.set(`PATCH /api/jornada/${jornadaId}`, () => paginaDelPortal(409));

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 1, errores: [] });
  });

  it("la foto no se da por subida", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    await encolarFoto({ momento: "checkin", jornadaId, foto: FOTO() });
    srv.estado.portal = true;

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 1, errores: [] });

    srv.estado.portal = false;
    adelantar(ESPERA_INICIAL_MS);
    await procesarCola(srv.enviar);
    expect(srv.jornadas.get(jornadaId)?.fotos.checkin).toBe("f-1");
  });

  it("el check-in de la cola no se descarta: se queda con todo lo que depende de él", async () => {
    await diaSinSenal();
    srv.estado.portal = true;

    expect(await procesarCola(srv.enviar)).toMatchObject({ pendientes: 4, errores: [] });
  });

  it("con señal, el check-out directo se va a la cola en vez de darse por cerrado", async () => {
    const { jornadaId } = await registrarCheckin(CHECKIN, srv.enviar);
    srv.estado.portal = true;

    expect(await registrarCheckout({ jornadaId, checkOut: CHECKOUT }, srv.enviar)).toEqual({
      duracionMinutos: null,
      enCola: true,
    });
    expect(await contarCola()).toEqual({ registros: 1, fotos: 0 });
  });

  it("con señal, el check-in directo se va a la cola en vez de fallar", async () => {
    srv.estado.portal = true;

    expect((await registrarCheckin(CHECKIN, srv.enviar)).enCola).toBe(true);
  });
});

describe("el orden de la cola", () => {
  // Dos altas en el mismo milisegundo empataban, y el desempate era el id
  // aleatorio: las fotos salían a veces al revés.
  it("dos altas en el mismo milisegundo se mandan en el orden en que entraron", async () => {
    const reloj = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-26T14:00:00.000Z"));
    try {
      const ids: string[] = [];
      for (let i = 0; i < 8; i++) ids.push(await enqueue("foto", { momento: "checkin", jornadaId: `j-${i}`, bytes: new ArrayBuffer(1) }));

      const enOrden = (await getAllItems()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((i) => i.id);
      expect(enOrden).toEqual(ids);
    } finally {
      reloj.mockRestore();
    }
  });
});

describe("faltanPorSubir", () => {
  it.each([
    [{ registros: 0, fotos: 0 }, ""],
    [{ registros: 0, fotos: 1 }, "Falta 1 foto por subir"],
    [{ registros: 0, fotos: 3 }, "Faltan 3 fotos por subir"],
    [{ registros: 1, fotos: 0 }, "Falta 1 registro por subir"],
    [{ registros: 1, fotos: 2 }, "Faltan 1 registro y 2 fotos por subir"],
    [{ registros: 2, fotos: 1 }, "Faltan 2 registros y 1 foto por subir"],
  ])("%o → «%s»", (cuenta, texto) => {
    expect(faltanPorSubir(cuenta)).toBe(texto);
  });
});
