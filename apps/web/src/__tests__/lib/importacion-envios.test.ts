import { describe, it, expect } from "vitest";
import { tablaDesdeMatriz, type ValorHoja } from "@/src/lib/importacion-apps-script";
import {
  agruparEnvios,
  COLUMNAS_LOG_ENVIOS,
  leerEnvios,
  planearEnvios,
  sentenciasEnvios,
  type EnvioLegado,
  type VersionEnErp,
} from "@/src/lib/importacion-envios";

/**
 * Todos los datos son inventados. La pestaña real trae correos y nombres de
 * clientes, y no entra al repositorio ni como fixture.
 */

const serial = (y: number, m: number, d: number, h = 0, mi = 0) =>
  (Date.UTC(y, m - 1, d, h, mi) - Date.UTC(1899, 11, 30)) / 86_400_000;

/** Las columnas en el orden de la hoja real, con las que el importador no lee. */
const ENCABEZADO = ["Fecha", "Hora", "No. Cotización", "Cliente", "Versión", "Remitente", "Destinatarios", "CC", "Asunto"];
const renglon = (fecha: ValorHoja, hora: ValorHoja, folio: ValorHoja, version: ValorHoja): ValorHoja[] => [
  fecha,
  hora,
  folio,
  "CLIENTE INVENTADO",
  version,
  "ventas@empresa.test",
  "compras@cliente.test",
  "",
  "Cotización",
];
const tabla = (...filas: ValorHoja[][]) =>
  tablaDesdeMatriz([ENCABEZADO, ...filas], COLUMNAS_LOG_ENVIOS, "Log Envios");

describe("leerEnvios", () => {
  it("lee número, versión y el instante del envío en hora de México", () => {
    const { envios, ilegibles } = leerEnvios(
      tabla(renglon(serial(2026, 10, 20), serial(1899, 12, 30, 11, 5), "PCOTOP-071", 1)),
    );
    expect(ilegibles).toEqual([]);
    expect(envios).toEqual([
      {
        fila: 2,
        numero: 71,
        anio: 2026,
        version: 1,
        enviada: new Date("2026-10-20T17:05:00.000Z"),
        cliente: "CLIENTE INVENTADO",
      },
    ]);
  });

  it("una hora capturada como texto se lee igual", () => {
    const { envios } = leerEnvios(tabla(renglon(serial(2026, 10, 20), "14:05", "PCOTOP-071", 1)));
    expect(envios[0].enviada.toISOString()).toBe("2026-10-20T20:05:00.000Z");
  });

  it("una hora que no se entiende no se vuelve medianoche: se reporta", () => {
    const { envios, ilegibles } = leerEnvios(tabla(renglon(serial(2026, 10, 20), "por la tarde", "PCOTOP-071", 1)));
    expect(envios).toEqual([]);
    expect(ilegibles).toEqual([{ fila: 2, motivo: "«Hora» no es una hora: «por la tarde»" }]);
  });

  it("el número no trae año: es el del día del envío en México, no en UTC", () => {
    const { envios } = leerEnvios(tabla(renglon(serial(2026, 12, 31), serial(1899, 12, 30, 23, 30), "PCOTOP-310", 0)));
    expect(envios[0].enviada.getUTCFullYear()).toBe(2027);
    expect(envios[0].anio).toBe(2026);
  });

  it("si el folio sí trae el año, se usa ese", () => {
    const { envios } = leerEnvios(tabla(renglon(serial(2026, 1, 8), 0.5, "PCOTOP-450-2025", 2)));
    expect(envios[0]).toMatchObject({ numero: 450, anio: 2025, version: 2 });
  });

  it("con la hora guardada en la zona de Los Ángeles, se lee con esa", () => {
    const { envios } = leerEnvios(
      tabla(renglon(serial(2026, 10, 20), serial(1899, 12, 30, 11, 5), "PCOTOP-071", 1)),
      "America/Los_Angeles",
    );
    expect(envios[0].enviada.toISOString()).toBe("2026-10-20T18:05:00.000Z");
  });

  it("lo que no se puede leer se reporta con su fila, no se adivina", () => {
    const { envios, ilegibles } = leerEnvios(
      tabla(
        renglon(serial(2026, 10, 20), 0.5, "COT 71", 1),
        renglon(serial(2026, 10, 20), 0.5, "PCOTOP-072", "v1"),
        renglon("20/10/2026", 0.5, "PCOTOP-073", 1),
      ),
    );
    expect(envios).toEqual([]);
    expect(ilegibles.map((i) => i.fila)).toEqual([2, 3, 4]);
    expect(ilegibles[0].motivo).toMatch(/PCOTOP-NNN/);
    expect(ilegibles[1].motivo).toMatch(/Versión/);
    expect(ilegibles[2].motivo).toMatch(/Fecha/);
  });
});

// ── El plan ───────────────────────────────────────────────────────────────────

const envio = (
  fila: number,
  numero: number,
  version: number,
  iso: string,
  anio = 2026,
  cliente = "CLIENTE INVENTADO",
): EnvioLegado => ({
  fila,
  numero,
  anio,
  version,
  enviada: new Date(iso),
  cliente,
});
/**
 * Una versión en el ERP. `fecha_solicitud` va a mediodía UTC, como la escribe
 * `importar:2026` (`fechaDeSerial`), y el cliente con su razón social completa.
 */
const enErp = (
  numero: number,
  version: number,
  estatus: string,
  fechaEnvio: string | null = null,
  extra: Partial<VersionEnErp> = {},
): VersionEnErp => ({
  numero,
  anio: 2026,
  version,
  estatus,
  fechaEnvio: fechaEnvio ? new Date(fechaEnvio) : null,
  fechaSolicitud: new Date("2026-01-05T12:00:00Z"),
  cliente: "Cliente Inventado, S.A. de C.V.",
  ...extra,
});

describe("agruparEnvios", () => {
  it("de los reenvíos de una versión se queda el último, como hace el ERP al sellar cada envío", () => {
    const [g] = agruparEnvios([
      envio(5, 80, 1, "2026-10-21T16:00:00Z"),
      envio(2, 80, 1, "2026-10-20T16:00:00Z"),
    ]);
    expect(g.fechaEnvio.toISOString()).toBe("2026-10-21T16:00:00.000Z");
    expect(g.filas).toEqual([5, 2]);
  });

  it("dos versiones de la misma cotización son dos envíos distintos", () => {
    expect(agruparEnvios([envio(2, 80, 0, "2026-10-20T16:00:00Z"), envio(3, 80, 1, "2026-10-25T16:00:00Z")])).toHaveLength(2);
  });
});

describe("planearEnvios", () => {
  const erp = [
    enErp(10, 0, "ENVIADA"),
    enErp(11, 1, "ASIGNADA", "2026-10-02T17:00:00.300Z"),
    enErp(12, 0, "ENVIADA", "2026-09-30T15:00:00Z"),
    enErp(13, 0, "REVISION"),
    enErp(14, 0, "PROCESO"),
    enErp(15, 0, "NO ASIGNADA"),
  ];

  const plan = planearEnvios(
    [
      envio(2, 10, 0, "2026-10-01T16:00:00Z"),
      envio(3, 11, 1, "2026-10-02T17:00:00Z"),
      envio(4, 12, 0, "2026-10-03T16:00:00Z"),
      envio(5, 13, 0, "2026-10-04T16:00:00Z"),
      envio(6, 14, 0, "2026-10-05T16:00:00Z"),
      envio(7, 15, 0, "2026-10-06T16:00:00Z"),
      envio(8, 10, 2, "2026-10-07T16:00:00Z"),
      envio(9, 99, 0, "2026-10-08T16:00:00Z"),
    ],
    erp,
  );

  it("llena las vacías, también la de una versión que el cliente no tomó: sí salió", () => {
    expect(plan.llenar.map((g) => g.numero)).toEqual([10, 15]);
  });

  it("la misma fecha al segundo no se vuelve a escribir", () => {
    expect(plan.iguales.map((g) => g.numero)).toEqual([11]);
  });

  it("si el ERP tiene otra fecha, la del ERP manda y se reporta", () => {
    expect(plan.distintas).toHaveLength(1);
    expect(plan.distintas[0]).toMatchObject({ numero: 12 });
    expect(plan.distintas[0].enErp.toISOString()).toBe("2026-09-30T15:00:00.000Z");
  });

  it("una versión en PROCESO o REVISION no se marca como enviada", () => {
    expect(plan.sinEnviar.map((g) => [g.numero, g.estatus])).toEqual([
      [13, "REVISION"],
      [14, "PROCESO"],
    ]);
  });

  it("distingue la versión que falta de la cotización que falta", () => {
    expect(plan.sinVersion.map((g) => [g.numero, g.version])).toEqual([[10, 2]]);
    expect(plan.sinCotizacion.map((g) => g.numero)).toEqual([99]);
  });

  it("el año cuenta: la 10 de 2025 no es la 10 de 2026", () => {
    const p = planearEnvios([envio(2, 10, 0, "2025-10-01T16:00:00Z", 2025)], erp);
    expect(p.sinCotizacion).toHaveLength(1);
    expect(p.llenar).toHaveLength(0);
  });
});

describe("planearEnvios: ¿es la misma cotización?", () => {
  // La numeración vuelve a empezar cada año. La 312 de 2025, enviada el 7 de
  // enero de 2026, se lee como la 312 de 2026, que nació en noviembre.
  it("un envío anterior a la fecha de solicitud del ERP es dudoso y no se escribe", () => {
    const p = planearEnvios(
      [envio(2, 312, 0, "2026-01-07T18:00:00Z")],
      [enErp(312, 0, "ENVIADA", null, { fechaSolicitud: new Date("2026-11-03T12:00:00Z") })],
    );
    expect(p.llenar).toEqual([]);
    expect(p.dudosos).toHaveLength(1);
    expect(p.dudosos[0].motivo).toMatch(/2026-01-07, antes de su fecha de solicitud en el ERP \(2026-11-03\)/);
  });

  it("enviada el mismo día que se solicitó, sí es ella", () => {
    const p = planearEnvios(
      [envio(2, 312, 0, "2026-11-03T23:00:00Z")],
      [enErp(312, 0, "ENVIADA", null, { fechaSolicitud: new Date("2026-11-03T12:00:00Z") })],
    );
    expect(p.llenar).toHaveLength(1);
  });

  it("los días se comparan en hora de México: las 19:00 del 2 de noviembre allá ya son el 3 en UTC", () => {
    const p = planearEnvios(
      [envio(2, 312, 0, "2026-11-03T01:00:00Z")],
      [enErp(312, 0, "ENVIADA", null, { fechaSolicitud: new Date("2026-11-03T12:00:00Z") })],
    );
    expect(p.dudosos).toHaveLength(1);
  });

  it("se comparan días, no instantes: la solicitud se guarda a mediodía UTC y el envío pudo ser antes ese mismo día", () => {
    // 05:00 en México del 3 de noviembre = 11:00 UTC, antes del mediodía UTC
    // con que `importar:2026` guarda la fecha de solicitud.
    const p = planearEnvios(
      [envio(2, 312, 0, "2026-11-03T11:00:00Z")],
      [enErp(312, 0, "ENVIADA", null, { fechaSolicitud: new Date("2026-11-03T12:00:00Z") })],
    );
    expect(p.dudosos).toEqual([]);
    expect(p.llenar).toHaveLength(1);
  });

  it("de varios envíos, cuenta el primero, vengan en el orden que vengan", () => {
    const p = planearEnvios(
      [envio(3, 312, 0, "2026-11-20T18:00:00Z"), envio(2, 312, 0, "2026-01-07T18:00:00Z")],
      [enErp(312, 0, "ENVIADA", null, { fechaSolicitud: new Date("2026-11-03T12:00:00Z") })],
    );
    expect(p.dudosos).toHaveLength(1);
  });

  it("si el cliente es otro, es dudoso aunque las fechas cuadren", () => {
    const p = planearEnvios(
      [envio(2, 20, 0, "2026-10-01T16:00:00Z", 2026, "OTRA EMPRESA")],
      [enErp(20, 0, "ENVIADA")],
    );
    expect(p.llenar).toEqual([]);
    expect(p.dudosos[0].motivo).toBe("la hoja dice «OTRA EMPRESA» y el ERP «Cliente Inventado, S.A. de C.V.»");
  });

  it("el mismo cliente escrito distinto (mayúsculas, sufijo legal) no es otro", () => {
    const p = planearEnvios(
      [envio(2, 20, 0, "2026-10-01T16:00:00Z", 2026, "CLIENTE INVENTADO SA DE CV")],
      [enErp(20, 0, "ENVIADA")],
    );
    expect(p.llenar).toHaveLength(1);
  });

  it("si la hoja no trae cliente, decide la fecha", () => {
    const p = planearEnvios([envio(2, 20, 0, "2026-10-01T16:00:00Z", 2026, "")], [enErp(20, 0, "ENVIADA")]);
    expect(p.llenar).toHaveLength(1);
  });

  it("la duda va antes que el estatus: si es otra cotización, su REVISION no dice nada", () => {
    const p = planearEnvios(
      [envio(2, 450, 0, "2026-07-17T16:00:00Z")],
      [enErp(450, 0, "REVISION", null, { fechaSolicitud: new Date("2026-11-20T12:00:00Z") })],
    );
    expect(p.sinEnviar).toEqual([]);
    expect(p.dudosos).toHaveLength(1);
  });
});

// ── Las escrituras ────────────────────────────────────────────────────────────

/** Doble de `neon()`: registra cada consulta y si llegó como plantilla o interpolada. */
function espia() {
  const llamadas: Array<{ texto: string; valores: unknown[]; interpolada: boolean }> = [];
  const sql = ((plantilla: TemplateStringsArray | string, ...valores: unknown[]) => {
    const esTemplate = typeof plantilla !== "string" && Array.isArray(plantilla.raw);
    const registro = esTemplate
      ? { texto: (plantilla as TemplateStringsArray).join("$?"), valores, interpolada: false }
      : { texto: String(plantilla), valores: [], interpolada: true };
    llamadas.push(registro);
    return registro;
  }) as never;
  return { sql, llamadas };
}

describe("sentenciasEnvios", () => {
  const plan = planearEnvios(
    [envio(4, 10, 0, "2026-10-01T16:00:00Z"), envio(9, 10, 0, "2026-10-03T22:30:00Z")],
    [enErp(10, 0, "ENVIADA")],
  );

  it("un UPDATE que no pisa una fecha puesta por el ERP, y su bitácora condicionada", () => {
    const { sql, llamadas } = espia();
    sentenciasEnvios(sql, plan, "importador", () => "id-fijo");
    expect(llamadas).toHaveLength(2);
    expect(llamadas.every((l) => !l.interpolada)).toBe(true);

    const [update, bitacora] = llamadas;
    expect(update.texto).toMatch(/UPDATE cotizaciones SET fecha_envio/);
    expect(update.texto).toMatch(/fecha_envio IS NULL/);
    expect(update.valores).toEqual(["2026-10-03T22:30:00.000Z", 10, 2026, 0]);

    expect(bitacora.texto).toMatch(/INSERT INTO bitacora[\s\S]*WHERE EXISTS/);
    expect(bitacora.valores).toContain("COT#010-2026");
    expect(bitacora.valores).toContain("id-fijo");
    const detalle = bitacora.valores.find((v) => typeof v === "string" && v.startsWith("Versión"));
    expect(detalle).toBe(
      "Versión 0: enviada al cliente el 03/10/2026 16:30 (hora de México). " +
        "Tomado de Log Envios del Apps Script, filas 4, 9.",
    );
  });

  it("sin nada por llenar no hay sentencias", () => {
    const { sql, llamadas } = espia();
    sentenciasEnvios(sql, { ...plan, llenar: [] }, "importador");
    expect(llamadas).toHaveLength(0);
  });
});
