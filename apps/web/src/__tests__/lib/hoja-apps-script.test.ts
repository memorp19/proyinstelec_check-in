import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * La lectura de las hojas del Apps Script en `scripts/hoja-apps-script.ts`.
 *
 * Lo que más importa es que no pueda escribir: con el OAuth de desarrollo el
 * token trae el alcance `drive` completo, y el bloqueo de métodos es la única
 * protección. No se habla con Google: el cliente de autenticación es un doble.
 */

vi.mock("@/src/lib/google-auth", async (importarReal) => ({
  ...(await importarReal<typeof import("@/src/lib/google-auth")>()),
  autenticar: vi.fn(),
  modoDeGoogle: vi.fn(),
}));

import { ALCANCES, autenticar, modoDeGoogle } from "@/src/lib/google-auth";
import type { Fila } from "@/src/lib/excel";
import { googleSoloLectura, matrizDeFilas, soloLectura } from "../../../../../scripts/hoja-apps-script";

/** Un cliente de autenticación falso: registra lo que se le pide y contesta "ok". */
function clienteFalso() {
  const pedidas: Array<{ method?: string; url?: string }> = [];
  const cliente = {
    request: vi.fn(async (opts: { method?: string; url?: string }) => {
      pedidas.push(opts);
      return "ok";
    }),
  };
  return { cliente, pedidas };
}

describe("soloLectura", () => {
  it("deja pasar GET, también cuando no dice el método", async () => {
    const { cliente, pedidas } = clienteFalso();
    soloLectura(cliente);
    await expect(cliente.request({ method: "GET", url: "/files" })).resolves.toBe("ok");
    await expect(cliente.request({ url: "/files" })).resolves.toBe("ok");
    expect(pedidas).toHaveLength(2);
  });

  it("rechaza cualquier otro método antes de que salga, en mayúsculas o no", () => {
    const { cliente, pedidas } = clienteFalso();
    soloLectura(cliente);
    for (const method of ["POST", "PATCH", "PUT", "DELETE", "post"]) {
      expect(() => cliente.request({ method, url: "/files/abc" })).toThrow(/Bloqueado: el importador solo lee/);
    }
    expect(pedidas).toEqual([]);
  });
});

describe("googleSoloLectura", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("con el OAuth de desarrollo pide `drive` (el token no trae otro) y bloquea escrituras", async () => {
    const { cliente } = clienteFalso();
    vi.mocked(modoDeGoogle).mockReturnValue("oauth-de-usuario");
    vi.mocked(autenticar).mockResolvedValue(cliente as never);

    const auth = (await googleSoloLectura("https://www.googleapis.com/auth/spreadsheets.readonly")) as never as {
      request: (o: { method?: string }) => unknown;
    };
    expect(autenticar).toHaveBeenCalledWith([ALCANCES.DRIVE]);
    expect(() => auth.request({ method: "POST" })).toThrow(/Bloqueado/);
  });

  it("con la cuenta de servicio pide el alcance de solo lectura, y también bloquea", async () => {
    const { cliente } = clienteFalso();
    vi.mocked(modoDeGoogle).mockReturnValue("cuenta-de-servicio");
    vi.mocked(autenticar).mockResolvedValue(cliente as never);

    const solo = "https://www.googleapis.com/auth/spreadsheets.readonly";
    const auth = (await googleSoloLectura(solo)) as never as { request: (o: { method?: string }) => unknown };
    expect(autenticar).toHaveBeenCalledWith([solo]);
    expect(() => auth.request({ method: "DELETE" })).toThrow(/Bloqueado/);
  });
});

describe("matrizDeFilas", () => {
  const celda = (valor: string, tipo = "s") => ({ valor, tipo, conFormatoDeFecha: false });

  it("cada valor en su columna aunque falten las de en medio, y los renglones vacíos como []", () => {
    const filas: Array<{ numero: number; celdas: Fila }> = [
      { numero: 1, celdas: { A: celda("Fecha"), C: celda("Activo") } },
      { numero: 3, celdas: { A: celda("46000.5", "n"), C: celda("1", "b"), AB: celda("al final") } },
    ];
    const m = matrizDeFilas(filas);
    expect(m).toHaveLength(3);
    expect(m[0]).toEqual(["Fecha", undefined, "Activo"]);
    expect(m[1]).toEqual([]);
    expect(m[2][0]).toBe(46000.5);
    expect(m[2][1]).toBeUndefined();
    expect(m[2][2]).toBe(true);
    expect(m[2][27]).toBe("al final");
  });

  it("los números quedan como número (las fechas siguen siendo seriales) y el falso como false", () => {
    const m = matrizDeFilas([{ numero: 1, celdas: { A: celda("2", "n"), B: celda("0", "b") } }]);
    expect(m[0]).toEqual([2, false]);
  });
});
