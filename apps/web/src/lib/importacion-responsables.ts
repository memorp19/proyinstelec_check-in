/**
 * OT_Responsables del catálogo del Apps Script → `ot_responsables`.
 *
 * Las dos tienen las mismas columnas: folio, correo, rol, área, quién asignó,
 * fecha y si sigue activo. Lo que el ERP agrega son sus reglas, y la carga las
 * respeta igual que la pantalla (`agregarResponsable`):
 *
 * - **Hasta tres activos por OT**, cada uno en un slot del 1 al 3. Los que ya
 *   capturó el ERP conservan el suyo; los de la hoja toman los libres, en el
 *   orden en que se asignaron. Si no cabe, se reporta.
 * - **La misma persona no puede estar activa dos veces en la misma OT.** Si el
 *   ERP ya la tiene activa, lo capturado en el ERP manda y la hoja no agrega
 *   nada.
 * - **Un activo tiene que ser usuario activo del ERP y tener iniciales.** Las
 *   iniciales son la llave con la que el ERP cruza personas; sin ellas la
 *   pantalla tampoco deja asignarlo.
 *
 * Los inactivos son historial: entran con `activo = false`, sin slot que
 * ocupar y sin exigir usuario, porque la persona pudo haberse ido.
 *
 * **Volver a correrla no duplica.** Un renglón con la misma OT, correo y fecha
 * (al segundo) ya está en el ERP y se salta.
 *
 * **Ojo con la recarga de 2026:** `importar:2026 --limpiar` borra los
 * responsables de las OT que recarga, también los capturados en el ERP. Esta
 * carga va **después** de cualquier recarga.
 */
import type { ConsultaSql } from "./importacion-2026";
import {
  instanteLocal,
  fechaLegible,
  mismoSegundo,
  siNoDe,
  textoDe,
  valor,
  ZONA_APPS_SCRIPT,
  type Tabla,
} from "./importacion-apps-script";

export const HOJA_OT_RESPONSABLES = "OT_Responsables";
export const COLUMNAS_OT_RESPONSABLES = [
  "Folio OT",
  "Correo",
  "Rol en la OT",
  "Area",
  "Asignado por",
  "Fecha",
  "Activo",
] as const;

/** Los slots de la tabla (`ot_responsables_slot_rango`): del 1 al 3. */
const SLOTS = [1, 2, 3];
/** El rol que pone el ERP cuando la hoja no trae uno. */
const ROL_POR_OMISION = "Responsable de la actividad";

export interface ResponsableLegado {
  fila: number;
  folio: string;
  correo: string;
  rol: string;
  area: string | null;
  asignadoPor: string;
  fecha: Date;
  activo: boolean;
}

export interface Ilegible {
  fila: number;
  motivo: string;
}

/** `OT` y seis dígitos, como los folios que carga `importar:2026`. */
const FOLIO_OT = /^OT\d{6}$/;

/** `zona` es la del archivo, en la que la hoja guardó la hora de la asignación. */
export function leerResponsables(
  t: Tabla,
  zona: string = ZONA_APPS_SCRIPT,
): { responsables: ResponsableLegado[]; ilegibles: Ilegible[] } {
  const responsables: ResponsableLegado[] = [];
  const ilegibles: Ilegible[] = [];

  for (const { fila, valores } of t.filas) {
    const folio = textoDe(valor(t, valores, "Folio OT")).toUpperCase();
    const correo = textoDe(valor(t, valores, "Correo")).toLowerCase();
    const asignadoPor = textoDe(valor(t, valores, "Asignado por")).toLowerCase();
    const activo = siNoDe(valor(t, valores, "Activo"));
    const fecha = instanteLocal(valor(t, valores, "Fecha"), zona);

    const falta = [
      !folio && "Folio OT",
      !correo && "Correo",
      !asignadoPor && "Asignado por",
      !fecha && "Fecha",
    ].filter(Boolean);
    if (falta.length) {
      ilegibles.push({ fila, motivo: `Vacío o ilegible: ${falta.join(", ")}` });
      continue;
    }
    if (activo === null) {
      ilegibles.push({ fila, motivo: "«Activo» no dice Sí ni No" });
      continue;
    }
    responsables.push({
      fila,
      folio,
      correo,
      rol: textoDe(valor(t, valores, "Rol en la OT")) || ROL_POR_OMISION,
      area: textoDe(valor(t, valores, "Area")) || null,
      asignadoPor,
      fecha: fecha!,
      activo,
    });
  }
  return { responsables, ilegibles };
}

// ── El plan ───────────────────────────────────────────────────────────────────

export interface ResponsableEnErp {
  folio: string;
  correo: string;
  activo: boolean;
  slot: number;
  fecha: Date;
}

export interface UsuarioEnErp {
  correo: string;
  iniciales: string | null;
  activo: boolean;
}

export interface PlanResponsables {
  /** Activos que entran, con el slot que toman. */
  altas: Array<ResponsableLegado & { slot: number }>;
  /** Inactivos que entran como historial. */
  historial: ResponsableLegado[];
  /** Ya están en el ERP: misma OT, correo y fecha. */
  yaImportados: ResponsableLegado[];
  /** El ERP ya tiene a esa persona activa en esa OT: manda lo del ERP. */
  yaActivosEnErp: ResponsableLegado[];
  /** La OT no existe en el ERP. `prueba` si el folio no tiene la forma OT999999. */
  sinOT: Array<{ folio: string; prueba: boolean; filas: number[] }>;
  /** Activos sin cuenta en el ERP, o sin iniciales. */
  sinUsuario: Array<ResponsableLegado & { motivo: string }>;
  /** La OT ya tiene tres activos. */
  sinLugar: ResponsableLegado[];
  /**
   * Renglones de la hoja que no entran por repetir otro: la misma persona
   * activa dos veces en la misma OT, o el mismo renglón de historial copiado.
   */
  repetidos: Array<{ fila: number; primeraFila: number; folio: string; correo: string }>;
  /** OT con responsables capturados en el ERP a los que la hoja agrega otros. */
  conLasDosFuentes: string[];
}

export function planearResponsables(params: {
  responsables: ResponsableLegado[];
  folios: Set<string>;
  enErp: ResponsableEnErp[];
  usuarios: UsuarioEnErp[];
}): PlanResponsables {
  const plan: PlanResponsables = {
    altas: [],
    historial: [],
    yaImportados: [],
    yaActivosEnErp: [],
    sinOT: [],
    sinUsuario: [],
    sinLugar: [],
    repetidos: [],
    conLasDosFuentes: [],
  };
  const usuarios = new Map(params.usuarios.map((u) => [u.correo.toLowerCase(), u]));
  const delErp = (folio: string) => params.enErp.filter((r) => r.folio === folio);
  const sinOT = new Map<string, number[]>();
  /** Activos de la hoja ya vistos, para detectar repetidos: folio|correo → fila. */
  const vistos = new Map<string, number>();
  /**
   * Historial ya visto: folio|correo|fecha → fila. El mismo renglón inactivo
   * dos veces entraría como dos filas de historial; en una segunda corrida ya
   * no, así que la primera carga sería la única con el duplicado.
   */
  const historialVisto = new Map<string, number>();
  /** Slots ocupados por OT: los del ERP más los que va tomando esta carga. */
  const ocupados = new Map<string, Set<number>>();

  // En el orden en que se asignaron: si una OT no tiene lugar para todos,
  // entran los primeros, como habría pasado capturándolos en el ERP.
  const ordenados = [...params.responsables].sort(
    (a, b) => a.fecha.getTime() - b.fecha.getTime() || a.fila - b.fila,
  );

  for (const r of ordenados) {
    if (!params.folios.has(r.folio)) {
      sinOT.set(r.folio, [...(sinOT.get(r.folio) ?? []), r.fila]);
      continue;
    }
    const erp = delErp(r.folio);
    if (erp.some((e) => e.correo === r.correo && mismoSegundo(e.fecha, r.fecha))) {
      plan.yaImportados.push(r);
      continue;
    }
    if (!r.activo) {
      const kh = `${r.folio}|${r.correo}|${Math.round(r.fecha.getTime() / 1000)}`;
      const primeraH = historialVisto.get(kh);
      if (primeraH !== undefined) {
        plan.repetidos.push({ fila: r.fila, primeraFila: primeraH, folio: r.folio, correo: r.correo });
        continue;
      }
      historialVisto.set(kh, r.fila);
      plan.historial.push(r);
      continue;
    }

    const k = `${r.folio}|${r.correo}`;
    const primera = vistos.get(k);
    if (primera !== undefined) {
      plan.repetidos.push({ fila: r.fila, primeraFila: primera, folio: r.folio, correo: r.correo });
      continue;
    }
    vistos.set(k, r.fila);

    if (erp.some((e) => e.activo && e.correo === r.correo)) {
      plan.yaActivosEnErp.push(r);
      continue;
    }
    const u = usuarios.get(r.correo);
    const motivo = !u
      ? "no es usuario del ERP"
      : !u.activo
        ? "está dado de baja en el ERP"
        : !u.iniciales
          ? "no tiene iniciales en el ERP"
          : null;
    if (motivo) {
      plan.sinUsuario.push({ ...r, motivo });
      continue;
    }

    let usados = ocupados.get(r.folio);
    if (!usados) {
      usados = new Set(erp.filter((e) => e.activo).map((e) => e.slot));
      ocupados.set(r.folio, usados);
    }
    const libre = SLOTS.find((s) => !usados!.has(s));
    if (libre === undefined) {
      plan.sinLugar.push(r);
      continue;
    }
    usados.add(libre);
    plan.altas.push({ ...r, slot: libre });
    if (erp.some((e) => e.activo) && !plan.conLasDosFuentes.includes(r.folio)) {
      plan.conLasDosFuentes.push(r.folio);
    }
  }

  plan.sinOT = [...sinOT].map(([folio, filas]) => ({ folio, prueba: !FOLIO_OT.test(folio), filas }));
  return plan;
}

// ── Las escrituras ────────────────────────────────────────────────────────────

/**
 * Un INSERT por responsable y su línea de bitácora.
 *
 * Si entre el reporte y la escritura alguien ocupa un slot desde la pantalla,
 * los índices únicos de la tabla hacen fallar el lote entero y no queda nada a
 * medias: se vuelve a correr y el plan nuevo ya lo ve.
 */
export function sentenciasResponsables<T>(
  sql: ConsultaSql<T>,
  plan: PlanResponsables,
  usuario: string,
  nuevoId: () => string = () => crypto.randomUUID(),
): T[] {
  // El historial no ocupa slot (el índice solo cuenta activos), pero la
  // columna es NOT NULL: lleva el 1, igual que el `default` de la tabla.
  const filas = [...plan.altas, ...plan.historial.map((r) => ({ ...r, slot: 1 }))];
  return filas.flatMap((r) => {
    const detalle =
      `${r.correo} · ${r.rol}${r.area ? ` · ${r.area}` : ""} · ` +
      (r.activo ? `activo en el slot ${r.slot}` : "inactivo (historial)") +
      ` · asignado el ${fechaLegible(r.fecha)} (hora de México). ` +
      `Tomado de OT_Responsables del Apps Script, fila ${r.fila}.`;
    return [
      sql`INSERT INTO ot_responsables (id, folio_ot, correo, rol, area, asignado_por, fecha, activo, slot)
           VALUES (${nuevoId()}, ${r.folio}, ${r.correo}, ${r.rol}, ${r.area}, ${r.asignadoPor},
                   ${r.fecha.toISOString()}, ${r.activo}, ${r.slot})`,
      sql`INSERT INTO bitacora (id, accion, usuario, referencia, detalle)
           VALUES (${nuevoId()}, 'RESPONSABLE_OT_IMPORTADO', ${usuario}, ${`OT#${r.folio}`}, ${detalle})`,
    ];
  });
}
