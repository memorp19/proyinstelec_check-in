import { describe, it, expect } from "vitest";
import {
  anioEn,
  diaEn,
  enteroDe,
  fraccionDeHora,
  fechaLegible,
  fechaYHora,
  instanteLocal,
  mismoSegundo,
  siNoDe,
  tablaDesdeMatriz,
  textoDe,
  valor,
} from "@/src/lib/importacion-apps-script";

/** El serial que guarda Sheets para esa hora de pared. */
const serial = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) =>
  (Date.UTC(y, m - 1, d, h, mi, s) - Date.UTC(1899, 11, 30)) / 86_400_000;

describe("instanteLocal: el serial es la hora de pared de la zona del archivo", () => {
  it("en la Ciudad de México, desde 2022 sin horario de verano, es UTC-6", () => {
    expect(instanteLocal(serial(2026, 11, 26, 14, 30))?.toISOString()).toBe("2026-11-26T20:30:00.000Z");
    expect(instanteLocal(serial(2026, 7, 15, 9, 0))?.toISOString()).toBe("2026-07-15T15:00:00.000Z");
  });

  it("antes de octubre de 2022 México tenía horario de verano: no se fija en -6", () => {
    expect(instanteLocal(serial(2022, 7, 1, 12, 0))?.toISOString()).toBe("2022-07-01T17:00:00.000Z");
  });

  it("justo después de un cambio de horario la primera aproximación falla: hace falta la segunda vuelta", () => {
    // 3 abr 2022: a las 2:00 el reloj saltó a las 3:00. Las 4:30 ya son UTC-5,
    // pero en el instante de la primera aproximación todavía regía UTC-6.
    expect(instanteLocal(serial(2022, 4, 3, 4, 30))?.toISOString()).toBe("2022-04-03T09:30:00.000Z");
  });

  it("los Controles están en la zona de Los Ángeles y se leen con la suya", () => {
    expect(instanteLocal(serial(2026, 11, 26, 14, 30), "America/Los_Angeles")?.toISOString()).toBe(
      "2026-11-26T22:30:00.000Z",
    );
  });

  it("redondea al segundo: la fracción del serial no es exacta en binario", () => {
    const s = serial(2026, 10, 3, 17, 45, 12) + 1e-9;
    expect(instanteLocal(s)?.toISOString()).toBe("2026-10-03T23:45:12.000Z");
  });

  it("un año tecleado en una columna de fecha no se convierte en 1905", () => {
    expect(instanteLocal(2026)).toBeNull();
    expect(instanteLocal(serial(2045, 1, 1))).toBeNull();
  });

  it("solo acepta números", () => {
    expect(instanteLocal("26/11/2026")).toBeNull();
    expect(instanteLocal(null)).toBeNull();
    expect(instanteLocal(Number.NaN)).toBeNull();
  });
});

describe("fechaYHora: fecha y hora en dos columnas", () => {
  it("une el día de una con la fracción de la otra", () => {
    const f = fechaYHora(serial(2026, 11, 2), serial(1899, 12, 30, 10, 15));
    expect(f?.toISOString()).toBe("2026-11-02T16:15:00.000Z");
  });

  it("de la hora solo toma la fracción, aunque traiga una fecha completa", () => {
    const f = fechaYHora(serial(2026, 11, 2), serial(2026, 10, 30, 10, 15));
    expect(f?.toISOString()).toBe("2026-11-02T16:15:00.000Z");
  });

  it("sin hora queda la medianoche de ese día en México, que sigue siendo ese día", () => {
    const f = fechaYHora(serial(2026, 11, 2), null)!;
    expect(f.toISOString()).toBe("2026-11-02T06:00:00.000Z");
    expect(fechaLegible(f)).toBe("02/11/2026 00:00");
  });

  it("sin fecha no hay instante", () => {
    expect(fechaYHora("", 0.5)).toBeNull();
  });

  it("una hora en texto se lee; una que no se entiende no se vuelve medianoche", () => {
    expect(fechaYHora(serial(2026, 11, 2), "10:15")?.toISOString()).toBe("2026-11-02T16:15:00.000Z");
    expect(fechaYHora(serial(2026, 11, 2), "10:15:30")?.toISOString()).toBe("2026-11-02T16:15:30.000Z");
    expect(fechaYHora(serial(2026, 11, 2), "a mediodía")).toBeNull();
  });

  it("sin hora, si la celda de fecha ya traía hora, se conserva", () => {
    expect(fechaYHora(serial(2026, 11, 2, 10, 15), "")?.toISOString()).toBe("2026-11-02T16:15:00.000Z");
  });
});

describe("fraccionDeHora", () => {
  it("número: su fracción, aunque traiga fecha", () => {
    expect(fraccionDeHora(0.5)).toBe(0.5);
    expect(fraccionDeHora(46000.25)).toBe(0.25);
  });

  it("texto HH:mm o HH:mm:ss", () => {
    expect(fraccionDeHora("06:00")).toBe(0.25);
    expect(fraccionDeHora("6:00:00")).toBe(0.25);
  });

  it("vacía no es medianoche: es que no hay hora", () => {
    expect(fraccionDeHora("")).toBeUndefined();
    expect(fraccionDeHora(null)).toBeUndefined();
  });

  it("lo demás no se adivina", () => {
    expect(fraccionDeHora("25:00")).toBeNull();
    expect(fraccionDeHora("10:75")).toBeNull();
    expect(fraccionDeHora("diez")).toBeNull();
    expect(fraccionDeHora(true)).toBeNull();
  });
});

describe("diaEn", () => {
  it("el día del calendario en México, no en UTC", () => {
    expect(diaEn(new Date("2026-11-03T01:00:00Z"))).toBe("2026-11-02");
    expect(diaEn(new Date("2026-11-03T12:00:00Z"))).toBe("2026-11-03");
  });
});

describe("anioEn: el año del calendario en México", () => {
  it("el 31 de diciembre a las 23:30 en México ya es 2027 en UTC, pero sigue siendo 2026", () => {
    const nochevieja = instanteLocal(serial(2026, 12, 31, 23, 30))!;
    expect(nochevieja.getUTCFullYear()).toBe(2027);
    expect(anioEn(nochevieja)).toBe(2026);
  });

  it("y el 1 de enero es 2027", () => {
    expect(anioEn(instanteLocal(serial(2027, 1, 1, 0, 30))!)).toBe(2027);
  });
});

describe("mismoSegundo", () => {
  it("la hoja guarda segundos y la base milisegundos", () => {
    expect(mismoSegundo(new Date("2026-11-02T16:15:00.000Z"), new Date("2026-11-02T16:15:00.400Z"))).toBe(true);
    expect(mismoSegundo(new Date("2026-11-02T16:15:00.000Z"), new Date("2026-11-02T16:15:01.000Z"))).toBe(false);
  });
});

describe("tablaDesdeMatriz: las columnas se buscan por su encabezado", () => {
  const matriz = [
    ["Extra", "Nombre", "", "Fecha", "Nombre"],
    ["x", "A", "", 1, "repetido"],
    ["", "", "", "", ""],
    [undefined, "B", null, 2],
  ];

  it("encuentra cada columna sin importar dónde esté", () => {
    const t = tablaDesdeMatriz(matriz, ["Fecha", "Nombre"], "Prueba");
    expect(t.columnas.get("Fecha")).toBe(3);
    expect(t.filas.map((f) => valor(t, f.valores, "Fecha"))).toEqual([1, 2]);
  });

  it("si un encabezado se repite gana el primero, como en el indexOf del Apps Script", () => {
    const t = tablaDesdeMatriz(matriz, ["Nombre"], "Prueba");
    expect(valor(t, t.filas[0].valores, "Nombre")).toBe("A");
  });

  it("se salta los renglones vacíos y conserva el número de fila de la hoja", () => {
    const t = tablaDesdeMatriz(matriz, [], "Prueba");
    expect(t.filas.map((f) => f.fila)).toEqual([2, 4]);
  });

  it("si falta una columna se detiene y dice cuál", () => {
    expect(() => tablaDesdeMatriz(matriz, ["Fecha", "Correo", "Hora"], "Log Envios")).toThrow(
      /«Log Envios» no tiene las columnas «Correo», «Hora»/,
    );
  });
});

describe("lectura de celdas", () => {
  it("textoDe entrega los enteros sin notación científica", () => {
    expect(textoDe(4501122596)).toBe("4501122596");
    expect(textoDe("  hola ")).toBe("hola");
    expect(textoDe(null)).toBe("");
  });

  it("enteroDe acepta número o texto de dígitos, y nada más", () => {
    expect(enteroDe(2)).toBe(2);
    expect(enteroDe("03")).toBe(3);
    expect(enteroDe("1.5")).toBeNull();
    expect(enteroDe("")).toBeNull();
  });

  it("siNoDe no adivina", () => {
    expect(siNoDe("Sí")).toBe(true);
    expect(siNoDe("si")).toBe(true);
    expect(siNoDe("No")).toBe(false);
    expect(siNoDe(true)).toBe(true);
    expect(siNoDe("Tal vez")).toBeNull();
    expect(siNoDe("")).toBeNull();
  });
});
