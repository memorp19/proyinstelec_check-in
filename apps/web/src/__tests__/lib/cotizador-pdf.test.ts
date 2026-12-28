/**
 * El PDF definitivo: sale de lo congelado —importes y foto—, nunca de lo
 * vivo. Lo que se prueba aquí es de dónde toma cada dato y qué guarda; cómo
 * queda el documento lo prueban las de `docs/`.
 *
 * Todos los datos son inventados.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/src/lib/cotizador-db", () => ({
  getArmado: vi.fn(),
  leerCongelado: vi.fn(),
  guardarFoto: vi.fn(),
  guardarPdfDefinitivo: vi.fn(),
  tomarFoto: vi.fn(),
  ConflictoDePdf: class ConflictoDePdf extends Error {
    constructor() {
      super("Alguien más generó el PDF de esta versión al mismo tiempo y se quedó el suyo.");
      this.name = "ConflictoDePdf";
    }
  },
}));
vi.mock("@/src/lib/cotizador/docs/generar", () => ({ generarDocumento: vi.fn() }));
vi.mock("@/src/lib/documentos-google", () => ({
  documentosDeGoogle: vi.fn(() => drive),
  plantillaDeCotizacion: vi.fn(() => "plantilla-de-prueba"),
}));
vi.mock("@/src/lib/drive-erp", () => ({
  ensureCarpetaCotizacion: vi.fn(),
  subirArchivoErp: vi.fn(),
}));

import {
  ConflictoDePdf,
  getArmado,
  guardarFoto,
  guardarPdfDefinitivo,
  leerCongelado,
  tomarFoto,
} from "@/src/lib/cotizador-db";
import { generarDocumento } from "@/src/lib/cotizador/docs/generar";
import { ensureCarpetaCotizacion, subirArchivoErp } from "@/src/lib/drive-erp";
import { documentoVacio } from "@/src/lib/cotizador";
import {
  generarPdfDefinitivo,
  puedeGenerarPdfDefinitivo,
  SinCongelar,
} from "@/src/lib/cotizador-pdf";

const V = { numero: 454, anio: 2026, version: 0 };

/** Lo que se mandó a la papelera, en orden. `vi.hoisted`: lo usa un mock. */
const drive = vi.hoisted(() => {
  const papelera: string[] = [];
  return {
    papelera,
    moverAPapelera: vi.fn(async (id: string) => {
      papelera.push(id);
    }),
  };
});

const partida = { id: "P1", orden: 1, titulo: "Una", conceptos: [] };

/** Lo vivo: el encabezado ya lo editó alguien después de congelar. */
const completo = {
  cotizacion: {
    numero: 454, anio: 2026, version: 0, folio: "PCOTOP-454-2026",
    cliente: "Cliente Renombrado", titulo: "Título editado", dirigida_a: "Otra Persona",
    estatus: "REVISION",
  },
  armado: {
    partidas: [partida],
    condiciones: { lugar: "la planta" },
    documento: { ...documentoVacio(), objeto: "lo vivo" },
  },
  // Lo recalculado hoy: no es lo que se congeló.
  resultado: { total: 999_999, moneda: "MXN" },
  docDriveId: "doc-borrador",
  pdfDriveId: "pdf-borrador",
  actualizadoEn: "2026-11-20T10:00:00.000Z",
};

const FOTO = {
  encabezado: { cliente: "Cliente Congelado", titulo: "Título congelado", dirigidaA: "Ing. Congelado" },
  documento: { ...documentoVacio(), objeto: "lo congelado", fecha: "" },
  direccionContacto: "Calle Congelada 1",
  direccionCliente: null,
};

const congelado = { resultado: { total: 1000, moneda: "MXN" }, letra: "MIL PESOS", foto: FOTO };

const generado = {
  docId: "doc-definitivo",
  pdf: { nombre: "PCOTOP-454-2026 Título congelado.pdf", contenido: Buffer.from("pdf"), mimeType: "application/pdf" },
  nombre: "PCOTOP-454-2026 Título congelado",
  fecha: "2026-11-23",
  fechaEsNueva: true,
  avisos: [],
  solicitudes: 10,
};

beforeEach(() => {
  vi.clearAllMocks();
  drive.papelera.length = 0;
  // clearAllMocks no quita implementaciones: las de una prueba no pasan a la otra.
  vi.mocked(guardarPdfDefinitivo).mockResolvedValue(undefined);
  vi.mocked(getArmado).mockResolvedValue(completo as never);
  vi.mocked(leerCongelado).mockResolvedValue(congelado as never);
  vi.mocked(ensureCarpetaCotizacion).mockResolvedValue({ folderId: "carpeta", folderUrl: "url-carpeta" } as never);
  vi.mocked(generarDocumento).mockResolvedValue(generado as never);
  vi.mocked(subirArchivoErp).mockResolvedValue({
    driveFileId: "pdf-definitivo",
    webViewLink: "https://drive.google.com/file/d/pdf-definitivo/view",
  } as never);
});

describe("generarPdfDefinitivo", () => {
  it("imprime la foto y los importes congelados, no el encabezado vivo ni el recálculo", async () => {
    await generarPdfDefinitivo(V);

    const [datos] = vi.mocked(generarDocumento).mock.calls[0];
    expect(datos.cliente).toBe("Cliente Congelado");
    expect(datos.titulo).toBe("Título congelado");
    expect(datos.documento.objeto).toBe("lo congelado");
    expect(datos.direccionContacto).toBe("Calle Congelada 1");
    expect(datos.calculo).toEqual({ total: 1000, moneda: "MXN" });
  });

  // generarDocumento apartaría los anteriores antes de subir y de guardar.
  it("no le pasa los anteriores a generarDocumento", async () => {
    await generarPdfDefinitivo(V);

    const [, entorno] = vi.mocked(generarDocumento).mock.calls[0];
    expect(entorno.anteriores).toBeUndefined();
  });

  it("manda a la papelera el anterior (el borrador) solo después de guardar el nuevo", async () => {
    await generarPdfDefinitivo(V);

    expect(drive.papelera).toEqual(["doc-borrador", "pdf-borrador"]);
    const guardado = vi.mocked(guardarPdfDefinitivo).mock.invocationCallOrder[0];
    const primeraAPapelera = drive.moverAPapelera.mock.invocationCallOrder[0];
    expect(guardado).toBeLessThan(primeraAPapelera);
  });

  /**
   * Un 5xx de Drive en la subida: en REVISION, el PDF anterior es el que el
   * revisor aprobó. Tiene que seguir vivo y la versión, apuntando a él.
   */
  it("si la subida del PDF falla, el anterior sigue vivo y la versión apunta a él", async () => {
    vi.mocked(subirArchivoErp).mockRejectedValue(new Error("Drive contestó 503"));

    await expect(generarPdfDefinitivo(V)).rejects.toThrow("Drive contestó 503");

    expect(drive.papelera).not.toContain("pdf-borrador");
    expect(drive.papelera).not.toContain("doc-borrador");
    // Sin guardar, la versión conserva sus ids: los del anterior.
    expect(guardarPdfDefinitivo).not.toHaveBeenCalled();
  });

  // No se sabe si la escritura entró: apapelerar sería peor que dejar de más.
  it("si el guardado falla por otra cosa, no aparta nada", async () => {
    vi.mocked(guardarPdfDefinitivo).mockRejectedValue(new Error("Neon contestó 500"));

    await expect(generarPdfDefinitivo(V)).rejects.toThrow("Neon contestó 500");
    expect(drive.papelera).toEqual([]);
  });

  it("si apartar el anterior falla, el nuevo ya quedó y solo lo avisa", async () => {
    drive.moverAPapelera.mockRejectedValueOnce(new Error("Drive contestó 500"));

    const pdf = await generarPdfDefinitivo(V);

    expect(pdf.pdfDriveId).toBe("pdf-definitivo");
    expect(pdf.avisos).toContain("No se pudo mandar a la papelera el documento anterior.");
  });

  it("lo guarda como el definitivo, reclamando lo que leyó, con la fecha si la acaba de fijar", async () => {
    const pdf = await generarPdfDefinitivo(V);

    expect(guardarPdfDefinitivo).toHaveBeenCalledWith({
      ...V,
      docDriveId: "doc-definitivo",
      pdfDriveId: "pdf-definitivo",
      fecha: "2026-11-23",
      actualizadoEn: "2026-11-20T10:00:00.000Z",
    });
    expect(pdf.pdfUrl).toBe("https://drive.google.com/file/d/pdf-definitivo/view");
  });

  // Regenerar con «Generar PDF» no mueve la fecha: ya la fijó el primero.
  it("si la fecha ya estaba fijada, no la vuelve a guardar", async () => {
    vi.mocked(generarDocumento).mockResolvedValue({ ...generado, fechaEsNueva: false } as never);

    await generarPdfDefinitivo(V);

    expect(vi.mocked(guardarPdfDefinitivo).mock.calls[0][0].fecha).toBeUndefined();
  });

  it("lo congelado antes de que existiera la foto: la toma ahora, la guarda y lo dice", async () => {
    vi.mocked(leerCongelado).mockResolvedValue({ ...congelado, foto: null } as never);
    vi.mocked(tomarFoto).mockResolvedValue(FOTO as never);
    vi.mocked(guardarFoto).mockResolvedValue(FOTO as never);

    const pdf = await generarPdfDefinitivo(V);

    expect(tomarFoto).toHaveBeenCalledWith(completo);
    expect(guardarFoto).toHaveBeenCalledWith({ ...V, foto: FOTO });
    expect(pdf.avisos[0]).toContain("se congeló antes de que existiera la foto");
  });

  it("con foto, no la vuelve a tomar", async () => {
    await generarPdfDefinitivo(V);
    expect(tomarFoto).not.toHaveBeenCalled();
    expect(guardarFoto).not.toHaveBeenCalled();
  });

  it("sin nada congelado no genera nada", async () => {
    vi.mocked(leerCongelado).mockResolvedValue(null);

    await expect(generarPdfDefinitivo(V)).rejects.toBeInstanceOf(SinCongelar);
    expect(generarDocumento).not.toHaveBeenCalled();
    expect(guardarPdfDefinitivo).not.toHaveBeenCalled();
  });

  it("si Google falla, no guarda nada", async () => {
    vi.mocked(generarDocumento).mockRejectedValue(new Error("Google contestó 500"));

    await expect(generarPdfDefinitivo(V)).rejects.toThrow("Google contestó 500");
    expect(guardarPdfDefinitivo).not.toHaveBeenCalled();
  });
});

/**
 * El botón está en la bandeja del revisor y en el envío. Dos generaciones a la
 * vez leen el mismo armado; solo una puede quedarse, y lo que creó la otra no
 * puede quedar en Drive sin que nadie apunte a ello.
 */
describe("generarPdfDefinitivo · dos a la vez", () => {
  it("se queda una, la otra recibe el conflicto y nada queda huérfano", async () => {
    // La fila del armado, con el reclamo de verdad: solo escribe quien trae el
    // updated_at vigente, y al escribir lo cambia.
    const fila = { updatedAt: completo.actualizadoEn, docDriveId: "doc-borrador", pdfDriveId: "pdf-borrador" };
    let tic = 0;
    vi.mocked(guardarPdfDefinitivo).mockImplementation(async (p) => {
      await Promise.resolve();
      if (p.actualizadoEn !== fila.updatedAt) throw new ConflictoDePdf();
      fila.updatedAt = `2026-11-20T10:00:0${++tic}.000Z`;
      fila.docDriveId = p.docDriveId;
      fila.pdfDriveId = p.pdfDriveId;
    });
    // Cada generación crea su Doc y sube su PDF.
    let n = 0;
    vi.mocked(generarDocumento).mockImplementation(async () => ({ ...generado, docId: `doc-${++n}` }) as never);
    let m = 0;
    vi.mocked(subirArchivoErp).mockImplementation(
      async () => ({ driveFileId: `pdf-${++m}`, webViewLink: `url-${m}` }) as never,
    );

    const [a, b] = await Promise.allSettled([generarPdfDefinitivo(V), generarPdfDefinitivo(V)]);

    const ganadas = [a, b].filter((r) => r.status === "fulfilled");
    const perdidas = [a, b].filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ganadas).toHaveLength(1);
    expect(perdidas).toHaveLength(1);
    expect(perdidas[0].reason).toBeInstanceOf(ConflictoDePdf);

    // Cada archivo creado, o es al que apunta la versión, o está en la papelera.
    const creados = ["doc-1", "doc-2", "pdf-1", "pdf-2"];
    for (const id of creados) {
      const apuntado = id === fila.docDriveId || id === fila.pdfDriveId;
      expect(apuntado || drive.papelera.includes(id), `${id} quedó huérfano`).toBe(true);
    }
    // Lo vigente no se fue a la papelera, y lo anterior sí, una sola vez.
    expect(drive.papelera).not.toContain(fila.docDriveId);
    expect(drive.papelera).not.toContain(fila.pdfDriveId);
    expect(drive.papelera.filter((id) => id === "pdf-borrador")).toHaveLength(1);
    expect(drive.papelera.filter((id) => id === "doc-borrador")).toHaveLength(1);
  });
});

describe("puedeGenerarPdfDefinitivo", () => {
  const enRevision = { estatus: "REVISION" as const, created_by: "duena@ejemplo.test", elaboro: "DUE" };
  const con = (...permisos: string[]) => ({ email: "alguien@ejemplo.test", rol: "campo", permisos });

  it.each([
    ["quien envía", con("modulo.cotizaciones", "cotizaciones.enviar")],
    ["quien revisa", con("modulo.cotizaciones", "cotizaciones.aprobar")],
    ["quien arma todas", con("modulo.cotizaciones", "cotizaciones.armar.todas")],
    ["quien la dio de alta", { email: "duena@ejemplo.test", rol: "campo", permisos: ["modulo.cotizaciones"] }],
  ])("en REVISION puede %s", (_quien, usuario) => {
    expect(puedeGenerarPdfDefinitivo(enRevision, usuario)).toEqual({ puede: true });
  });

  it("con solo el módulo, y ajena, no: 403", () => {
    const r = puedeGenerarPdfDefinitivo(enRevision, con("modulo.cotizaciones"));
    expect(r).toMatchObject({ puede: false, status: 403 });
  });

  // Ese PDF es el que tiene el cliente.
  it.each(["ENVIADA", "ASIGNADA", "NO ASIGNADA"] as const)("en %s nunca: 409", (estatus) => {
    const r = puedeGenerarPdfDefinitivo({ ...enRevision, estatus }, con("cotizaciones.enviar"));
    expect(r).toMatchObject({ puede: false, status: 409 });
    if (!r.puede) expect(r.motivo).toContain("no se regenera");
  });

  it("en PROCESO todavía no: se genera al mandarla a revisión", () => {
    const r = puedeGenerarPdfDefinitivo({ ...enRevision, estatus: "PROCESO" }, con("cotizaciones.enviar"));
    expect(r).toMatchObject({ puede: false, status: 409 });
    if (!r.puede) expect(r.motivo).toContain("Ver cotización");
  });
});
