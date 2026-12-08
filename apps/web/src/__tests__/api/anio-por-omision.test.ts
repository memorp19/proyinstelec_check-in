import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * El año que toman las listas cuando la petición no lo trae.
 *
 * El servidor corre en UTC: a las 23:30 del 31 de diciembre en México ya son
 * las 05:30 del 1 de enero allá. Estas pruebas fijan el reloj en ese momento y
 * comprueban que las tres listas sigan en el año de México.
 *
 * El proceso de las pruebas también se pone en UTC. Si corriera en la zona de
 * quien programa (México), `new Date().getFullYear()` daría el año correcto y
 * la prueba no vería el error que existe en Vercel.
 */
const zonaDelProceso = process.env.TZ;
const zonaResuelta = Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  // Borrar la variable no regresa la zona anterior: hay que ponerla de vuelta.
  process.env.TZ = zonaDelProceso ?? zonaResuelta;
});

vi.mock("@/src/auth", () => ({ auth: vi.fn() }));
vi.mock("@/src/lib/cotizaciones", async (importarReal) => ({
  ...(await importarReal<typeof import("@/src/lib/cotizaciones")>()),
  buscarCotizaciones: vi.fn(),
  siguienteNumeroCotizacion: vi.fn(),
  versionesDe: vi.fn(),
}));
// El alta no se prueba aquí; se dobla para no arrastrar Drive ni correo.
vi.mock("@/src/lib/cotizaciones-flujos", () => ({ crearCotizacionCompleta: vi.fn() }));
vi.mock("@/src/lib/ot", async (importarReal) => ({
  ...(await importarReal<typeof import("@/src/lib/ot")>()),
  listOTDeAnio: vi.fn(),
  responsablesActivosPorFolio: vi.fn(),
}));

import { auth } from "@/src/auth";
const mockAuth = auth as unknown as ReturnType<typeof vi.fn>;

import { buscarCotizaciones, siguienteNumeroCotizacion, versionesDe } from "@/src/lib/cotizaciones";
import { listOTDeAnio, responsablesActivosPorFolio } from "@/src/lib/ot";
import { GET as listaCotizaciones } from "@/app/api/erp/cotizaciones/route";
import { GET as listaOT } from "@/app/api/erp/ot/route";
import { GET as bandejaRevision } from "@/app/api/erp/revision/route";

const SESION = {
  user: {
    email: "revisor@empresa.test",
    rol: "campo",
    permisos: ["modulo.cotizaciones", "modulo.ot", "cotizaciones.aprobar"],
  },
};

const pedir = (ruta: string) => new NextRequest(`http://localhost${ruta}`);

/** 23:30 del 31 de diciembre en México = 05:30 del 1 de enero en UTC. */
const NOCHEVIEJA_EN_MEXICO = new Date("2026-12-31T23:30:00-06:00");

beforeEach(() => {
  vi.clearAllMocks();
  // Solo se finge la fecha: los temporizadores reales siguen, y las promesas también.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOCHEVIEJA_EN_MEXICO);
  mockAuth.mockResolvedValue(SESION);
  vi.mocked(buscarCotizaciones).mockResolvedValue([]);
  vi.mocked(versionesDe).mockResolvedValue(new Map());
  vi.mocked(siguienteNumeroCotizacion).mockResolvedValue(312);
  vi.mocked(listOTDeAnio).mockResolvedValue([]);
  vi.mocked(responsablesActivosPorFolio).mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sin año en la petición, el de México", () => {
  it("el reloj de la prueba está donde debe: para el servidor ya es el año nuevo", () => {
    expect(new Date().getFullYear()).toBe(2027);
  });

  it("la bandeja del revisor, que nunca manda el año, sigue en 2026", async () => {
    const res = await bandejaRevision(pedir("/api/erp/revision"));
    expect(res.status).toBe(200);
    expect(buscarCotizaciones).toHaveBeenCalledWith({ anio: 2026, estatus: "REVISION" });
  });

  it("la lista de cotizaciones sigue en 2026", async () => {
    await listaCotizaciones(pedir("/api/erp/cotizaciones"));
    expect(vi.mocked(buscarCotizaciones).mock.calls[0][0]).toMatchObject({ anio: 2026 });
  });

  it("el número propuesto para el alta es del año de México, no una 001 del año nuevo", async () => {
    const res = await listaCotizaciones(pedir("/api/erp/cotizaciones?siguiente=1"));
    expect(siguienteNumeroCotizacion).toHaveBeenCalledWith(2026);
    expect(await res.json()).toEqual({ numero: 312, anio: 2026 });
  });

  it("la lista de OT sigue en 2026", async () => {
    const res = await listaOT(pedir("/api/erp/ot"));
    expect(res.status).toBe(200);
    expect(listOTDeAnio).toHaveBeenCalledWith(2026);
  });
});

describe("a la medianoche en México ya es el año nuevo", () => {
  it("las tres listas pasan a 2027", async () => {
    vi.setSystemTime(new Date("2027-01-01T00:00:00-06:00"));
    await bandejaRevision(pedir("/api/erp/revision"));
    await listaCotizaciones(pedir("/api/erp/cotizaciones"));
    await listaOT(pedir("/api/erp/ot"));
    expect(vi.mocked(buscarCotizaciones).mock.calls.map((c) => c[0].anio)).toEqual([2027, 2027]);
    expect(listOTDeAnio).toHaveBeenCalledWith(2027);
  });
});

describe("si la petición trae el año, manda la petición", () => {
  it("en las tres rutas", async () => {
    await bandejaRevision(pedir("/api/erp/revision?anio=2025"));
    await listaCotizaciones(pedir("/api/erp/cotizaciones?anio=2025"));
    await listaOT(pedir("/api/erp/ot?anio=2025"));
    expect(vi.mocked(buscarCotizaciones).mock.calls.map((c) => c[0].anio)).toEqual([2025, 2025]);
    expect(listOTDeAnio).toHaveBeenCalledWith(2025);
  });

  it("un año que no es número en OT sigue respondiendo 400", async () => {
    const res = await listaOT(pedir("/api/erp/ot?anio=dos-mil"));
    expect(res.status).toBe(400);
  });
});
