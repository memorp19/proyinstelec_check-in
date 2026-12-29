import { describe, it, expect } from "vitest";
import { tablaDesdeMatriz, type ValorHoja } from "@/src/lib/importacion-apps-script";
import {
  COLUMNAS_OT_RESPONSABLES,
  leerResponsables,
  planearResponsables,
  sentenciasResponsables,
  type ResponsableEnErp,
  type ResponsableLegado,
  type UsuarioEnErp,
} from "@/src/lib/importacion-responsables";

/** Todos los datos son inventados: folios, correos y fechas. */

const serial = (y: number, m: number, d: number, h = 0, mi = 0) =>
  (Date.UTC(y, m - 1, d, h, mi) - Date.UTC(1899, 11, 30)) / 86_400_000;

const tabla = (...filas: ValorHoja[][]) =>
  tablaDesdeMatriz([[...COLUMNAS_OT_RESPONSABLES], ...filas], COLUMNAS_OT_RESPONSABLES, "OT_Responsables");

describe("leerResponsables", () => {
  it("normaliza folio y correos, lee Sí/No y la hora de México", () => {
    const { responsables, ilegibles } = leerResponsables(
      tabla(["ot001260", " Ana@Empresa.TEST ", "Responsable de la OT", "Operaciones", "Jefe@empresa.test", serial(2026, 11, 14, 9, 30), "Sí"]),
    );
    expect(ilegibles).toEqual([]);
    expect(responsables).toEqual([
      {
        fila: 2,
        folio: "OT001260",
        correo: "ana@empresa.test",
        rol: "Responsable de la OT",
        area: "Operaciones",
        asignadoPor: "jefe@empresa.test",
        fecha: new Date("2026-11-14T15:30:00.000Z"),
        activo: true,
      },
    ]);
  });

  it("sin rol ni área toma el rol del ERP y deja el área vacía", () => {
    const { responsables } = leerResponsables(
      tabla(["OT001260", "ana@empresa.test", "", "", "jefe@empresa.test", serial(2026, 11, 14), "No"]),
    );
    expect(responsables[0]).toMatchObject({ rol: "Responsable de la actividad", area: null, activo: false });
  });

  it("lo que falta o no se entiende se reporta con su fila", () => {
    const { responsables, ilegibles } = leerResponsables(
      tabla(
        ["OT001260", "", "Rol", "", "jefe@empresa.test", serial(2026, 11, 14), "Sí"],
        ["OT001260", "ana@empresa.test", "Rol", "", "jefe@empresa.test", "14/11/2026", "Sí"],
        ["OT001260", "ana@empresa.test", "Rol", "", "jefe@empresa.test", serial(2026, 11, 14), "Quizá"],
      ),
    );
    expect(responsables).toEqual([]);
    expect(ilegibles.map((i) => [i.fila, i.motivo])).toEqual([
      [2, "Vacío o ilegible: Correo"],
      [3, "Vacío o ilegible: Fecha"],
      [4, "«Activo» no dice Sí ni No"],
    ]);
  });
});

// ── El plan ───────────────────────────────────────────────────────────────────

let fila = 1;
const hoja = (
  folio: string,
  correo: string,
  iso: string,
  activo = true,
  extra: Partial<ResponsableLegado> = {},
): ResponsableLegado => ({
  fila: ++fila,
  folio,
  correo,
  rol: "Responsable de la OT",
  area: "Operaciones",
  asignadoPor: "jefe@empresa.test",
  fecha: new Date(iso),
  activo,
  ...extra,
});
const erp = (folio: string, correo: string, slot: number, iso: string, activo = true): ResponsableEnErp => ({
  folio,
  correo,
  slot,
  activo,
  fecha: new Date(iso),
});
const usuario = (correo: string, iniciales: string | null = "XX", activo = true): UsuarioEnErp => ({
  correo,
  iniciales,
  activo,
});

const USUARIOS = ["a", "b", "c", "d", "e"].map((x) => usuario(`${x}@empresa.test`, x.toUpperCase()));
const FOLIOS = new Set(["OT001260", "OT002260", "OT003260"]);

describe("planearResponsables", () => {
  it("una OT que no está en la base se reporta; un folio que no es OT999999 es de prueba", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT999260", "a@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT001260-PRUEBA-1", "a@empresa.test", "2026-11-14T15:00:00Z"),
      ],
      folios: FOLIOS,
      enErp: [],
      usuarios: USUARIOS,
    });
    expect(plan.altas).toEqual([]);
    expect(plan.sinOT.map((s) => [s.folio, s.prueba])).toEqual([
      ["OT999260", false],
      ["OT001260-PRUEBA-1", true],
    ]);
  });

  it("lo capturado en el ERP manda: la misma persona activa no se agrega otra vez", () => {
    const plan = planearResponsables({
      responsables: [hoja("OT001260", "a@empresa.test", "2026-11-14T15:00:00Z")],
      folios: FOLIOS,
      enErp: [erp("OT001260", "a@empresa.test", 1, "2026-11-20T18:00:00Z")],
      usuarios: USUARIOS,
    });
    expect(plan.altas).toEqual([]);
    expect(plan.yaActivosEnErp).toHaveLength(1);
  });

  it("volver a correrla no duplica: misma OT, correo y fecha al segundo", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT001260", "a@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT001260", "b@empresa.test", "2026-11-10T15:00:00Z", false),
      ],
      folios: FOLIOS,
      enErp: [
        erp("OT001260", "a@empresa.test", 1, "2026-11-14T15:00:00.500Z"),
        erp("OT001260", "b@empresa.test", 1, "2026-11-10T15:00:00Z", false),
      ],
      usuarios: USUARIOS,
    });
    expect(plan.yaImportados).toHaveLength(2);
    expect(plan.altas).toEqual([]);
    expect(plan.historial).toEqual([]);
  });

  it("los slots ocupados en el ERP se respetan y los de la hoja toman los libres, por fecha", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT002260", "d@empresa.test", "2026-11-16T15:00:00Z"),
        hoja("OT002260", "b@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT002260", "c@empresa.test", "2026-11-15T15:00:00Z"),
      ],
      folios: FOLIOS,
      enErp: [erp("OT002260", "a@empresa.test", 2, "2026-11-20T18:00:00Z")],
      usuarios: USUARIOS,
    });
    expect(plan.altas.map((r) => [r.correo, r.slot])).toEqual([
      ["b@empresa.test", 1],
      ["c@empresa.test", 3],
    ]);
    expect(plan.sinLugar.map((r) => r.correo)).toEqual(["d@empresa.test"]);
    expect(plan.conLasDosFuentes).toEqual(["OT002260"]);
  });

  it("reasignar a quien ya estuvo y se dio de baja es legítimo: su fila vieja es historial", () => {
    const plan = planearResponsables({
      responsables: [hoja("OT003260", "a@empresa.test", "2026-11-20T15:00:00Z")],
      folios: FOLIOS,
      enErp: [erp("OT003260", "a@empresa.test", 1, "2026-11-01T18:00:00Z", false)],
      usuarios: USUARIOS,
    });
    expect(plan.yaActivosEnErp).toEqual([]);
    expect(plan.altas.map((r) => [r.correo, r.slot])).toEqual([["a@empresa.test", 1]]);
  });

  it("un responsable dado de baja en el ERP libera su slot", () => {
    const plan = planearResponsables({
      responsables: [hoja("OT003260", "b@empresa.test", "2026-11-14T15:00:00Z")],
      folios: FOLIOS,
      enErp: [erp("OT003260", "a@empresa.test", 1, "2026-11-01T18:00:00Z", false)],
      usuarios: USUARIOS,
    });
    expect(plan.altas.map((r) => r.slot)).toEqual([1]);
    expect(plan.conLasDosFuentes).toEqual([]);
  });

  it("un activo necesita ser usuario activo del ERP y tener iniciales", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT001260", "nadie@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT001260", "baja@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT001260", "sin@empresa.test", "2026-11-14T15:00:00Z"),
      ],
      folios: FOLIOS,
      enErp: [],
      usuarios: [usuario("baja@empresa.test", "BJ", false), usuario("sin@empresa.test", null)],
    });
    expect(plan.altas).toEqual([]);
    expect(plan.sinUsuario.map((r) => r.motivo)).toEqual([
      "no es usuario del ERP",
      "está dado de baja en el ERP",
      "no tiene iniciales en el ERP",
    ]);
  });

  it("el historial entra aunque la persona ya no sea usuario: pudo haberse ido", () => {
    const plan = planearResponsables({
      responsables: [hoja("OT001260", "seFue@empresa.test".toLowerCase(), "2026-11-01T15:00:00Z", false)],
      folios: FOLIOS,
      enErp: [],
      usuarios: [],
    });
    expect(plan.historial).toHaveLength(1);
    expect(plan.sinUsuario).toEqual([]);
  });

  it("el mismo renglón de historial copiado dos veces entra una sola vez", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT001260", "a@empresa.test", "2026-11-01T15:00:00Z", false),
        hoja("OT001260", "a@empresa.test", "2026-11-01T15:00:00Z", false),
        hoja("OT001260", "a@empresa.test", "2026-11-05T15:00:00Z", false),
      ],
      folios: FOLIOS,
      enErp: [],
      usuarios: USUARIOS,
    });
    expect(plan.historial).toHaveLength(2);
    expect(plan.repetidos).toHaveLength(1);
    expect(plan.repetidos[0].primeraFila).toBe(plan.historial[0].fila);
  });

  it("la misma persona activa dos veces en la hoja: gana la primera", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT001260", "a@empresa.test", "2026-11-14T15:00:00Z"),
        hoja("OT001260", "a@empresa.test", "2026-11-15T15:00:00Z"),
      ],
      folios: FOLIOS,
      enErp: [],
      usuarios: USUARIOS,
    });
    expect(plan.altas).toHaveLength(1);
    expect(plan.repetidos).toHaveLength(1);
    expect(plan.repetidos[0].primeraFila).toBe(plan.altas[0].fila);
  });
});

// ── Las escrituras ────────────────────────────────────────────────────────────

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

describe("sentenciasResponsables", () => {
  it("cada responsable con su slot, el historial en el 1 e inactivo, y su bitácora", () => {
    const plan = planearResponsables({
      responsables: [
        hoja("OT001260", "a@empresa.test", "2026-11-14T15:00:00Z", true, { rol: "Seguridad (SSO)", area: null }),
        hoja("OT001260", "b@empresa.test", "2026-11-01T15:00:00Z", false),
      ],
      folios: FOLIOS,
      enErp: [erp("OT001260", "c@empresa.test", 1, "2026-11-20T18:00:00Z")],
      usuarios: USUARIOS,
    });
    let n = 0;
    const { sql, llamadas } = espia();
    sentenciasResponsables(sql, plan, "importador", () => `id-${++n}`);

    expect(llamadas).toHaveLength(4);
    expect(llamadas.every((l) => !l.interpolada)).toBe(true);
    const [alta, bitAlta, historial] = llamadas;
    expect(alta.texto).toMatch(/INSERT INTO ot_responsables/);
    expect(alta.valores).toEqual([
      "id-1",
      "OT001260",
      "a@empresa.test",
      "Seguridad (SSO)",
      null,
      "jefe@empresa.test",
      "2026-11-14T15:00:00.000Z",
      true,
      2,
    ]);
    expect(bitAlta.texto).toMatch(/'RESPONSABLE_OT_IMPORTADO'/);
    // La referencia sigue la convención del ERP para una OT (`OT#folio`), para
    // que un filtro de bitácora por OT encuentre también lo importado.
    expect(bitAlta.valores.slice(0, 3)).toEqual(["id-2", "importador", "OT#OT001260"]);
    expect(bitAlta.valores.at(-1)).toMatch(/activo en el slot 2 · asignado el 14\/11\/2026 09:00 \(hora de México\)/);
    expect(historial.valores.slice(-2)).toEqual([false, 1]);
  });
});
