/**
 * Carga en `ot_responsables` los responsables de OT del catálogo del Apps
 * Script (pestaña «OT_Responsables»), sin duplicar lo que ya se capturó en el
 * ERP. Las reglas están en `apps/web/src/lib/importacion-responsables.ts`.
 *
 * Va DESPUÉS de cualquier `importar:2026 --limpiar`: esa recarga borra los
 * responsables de las OT que vuelve a cargar.
 *
 * NO ESCRIBE NADA POR DEFECTO. Sin `--aplicar` solo reporta.
 *
 * Uso, desde la raíz del repositorio:
 *   pnpm responsables:importar --libro=<id>                                   # solo reporta
 *   pnpm responsables:importar --libro=<id> --ensayo  --destino=ep-xxx.neon.tech[/base]
 *   pnpm responsables:importar --libro=<id> --aplicar --destino=ep-xxx.neon.tech[/base]
 *
 * Opciones:
 *   --libro=<id>       la hoja de Google del catálogo del Apps Script. Su ID
 *                      está en el 00_Config del Apps Script; en Drive la hoja se
 *                      llama «Pruebas» (la de 45 pestañas, no la de una)
 *   --archivo=<ruta>   un .xlsx exportado del catálogo, en vez de Google
 *   --hoja=<nombre>    la pestaña (default: OT_Responsables)
 *   --zona=<IANA>      la zona en la que la hoja guardó las horas. Con Google
 *                      sale del archivo; con --archivo, America/Mexico_City
 *   --usuario=<quien>  queda en la bitácora (default: importador)
 *   --reporte=<ruta>   guarda el plan completo en JSON. Trae correos de
 *                      personas y folios reales: ponlo fuera del repositorio
 */
import { config } from "dotenv";
import { writeFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { fechaLegible, tablaDesdeMatriz } from "../apps/web/src/lib/importacion-apps-script";
import {
  COLUMNAS_OT_RESPONSABLES,
  HOJA_OT_RESPONSABLES,
  leerResponsables,
  planearResponsables,
  sentenciasResponsables,
  type PlanResponsables,
  type ResponsableEnErp,
  type ResponsableLegado,
} from "../apps/web/src/lib/importacion-responsables";
import { destinoSugerido, ejecutarLote, leerBanderas, opcion, verificarDestino } from "./guardas";
import { leerPestana } from "./hoja-apps-script";

config({ path: "apps/web/.env.local" });

const HOJA = opcion("hoja") ?? HOJA_OT_RESPONSABLES;
const ARCHIVO = opcion("archivo");
const LIBRO = opcion("libro");
const ZONA = opcion("zona");
const USUARIO = opcion("usuario") ?? "importador";
const REPORTE = opcion("reporte");

const banderas = leerBanderas();

if (!process.env.DATABASE_URL) {
  console.error("❌  Falta DATABASE_URL (apps/web/.env.local)");
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);
const HOST = new URL(process.env.DATABASE_URL).host;

const quien = (r: ResponsableLegado) =>
  `[fila ${String(r.fila).padStart(3)}] ${r.folio} · ${r.correo} · ${r.rol}`;

const lista = (titulo: string, renglones: string[], nota?: string) => {
  if (renglones.length === 0) return;
  console.log(`\n${titulo}`);
  for (const r of renglones) console.log(`    ${r}`);
  if (nota) console.log(`      ${nota}`);
};

function reportar(plan: PlanResponsables): void {
  const sinOT = plan.sinOT.reduce((n, s) => n + s.filas.length, 0);
  console.log(
    `\n🗃️  Contra ${HOST}: ${plan.altas.length} activos y ${plan.historial.length} de historial por cargar · ` +
      `${plan.yaImportados.length + plan.yaActivosEnErp.length} ya en el ERP · ${sinOT} sin OT en la base`,
  );
  lista(
    "👷  Activos que entran:",
    plan.altas.map((r) => `${quien(r)} · slot ${r.slot} · desde ${fechaLegible(r.fecha)}`),
  );
  lista(
    "🗂️   Historial (inactivos) que entra:",
    plan.historial.map((r) => `${quien(r)} · ${fechaLegible(r.fecha)}`),
  );
  lista(
    "🔀  OT con responsables capturados en el ERP a los que la hoja agrega otros:",
    plan.conLasDosFuentes,
    "Revisa que el equipo resultante sea el correcto: las dos fuentes se suman.",
  );
  lista(
    "✔️   Ya activos en el ERP (manda lo capturado en el ERP, no se agregan):",
    plan.yaActivosEnErp.map(quien),
  );
  lista("✔️   Ya importados antes (misma OT, correo y fecha):", plan.yaImportados.map(quien));
  lista(
    "👤  Activos que no se pueden asignar:",
    plan.sinUsuario.map((r) => `${quien(r)} — ${r.motivo}`),
    "Dalos de alta (con iniciales) en Admin → Usuarios y vuelve a correr esto.",
  );
  lista(
    "🚧  La OT ya tiene tres activos (no caben):",
    plan.sinLugar.map(quien),
    "Da de baja a uno en el ERP o en la hoja, y vuelve a correr esto.",
  );
  lista(
    "🔁  Renglones repetidos en la hoja: la misma persona activa dos veces, o el mismo historial (gana el primero):",
    plan.repetidos.map((r) => `[fila ${r.fila}] ${r.folio} · ${r.correo} — ya venía en la fila ${r.primeraFila}`),
  );
  lista(
    "❓  OT que no están en esta base:",
    plan.sinOT.map(
      (s) => `${s.folio}${s.prueba ? "  (folio de prueba del Apps Script)" : ""}   filas ${s.filas.join(", ")}`,
    ),
    "Las de prueba no se cargan nunca. Las demás, si la base es una carga vieja, faltan por recargar.",
  );
}

async function main() {
  const modo = banderas.ensayo
    ? "  (ENSAYO — escribe y revierte)"
    : banderas.aplicar
      ? ""
      : "  (REPORTE — no escribe nada)";
  console.log(`\n👷  Responsables de OT desde el Apps Script${modo}\n`);
  verificarDestino(HOST, banderas, "Este script agrega responsables de OT");

  if (!ARCHIVO && !LIBRO) {
    console.error(
      "❌  Falta de dónde leer: --libro=<id del catálogo del Apps Script> o --archivo=<.xlsx exportado>.\n" +
        "    El ID está en el 00_Config del Apps Script; en Drive la hoja se llama «Pruebas».",
    );
    process.exit(1);
  }
  const pestana = await leerPestana({ hoja: HOJA, libro: LIBRO, archivo: ARCHIVO, zona: ZONA });
  const tabla = tablaDesdeMatriz(pestana.matriz, COLUMNAS_OT_RESPONSABLES, HOJA);
  const { responsables, ilegibles } = leerResponsables(tabla, pestana.zona);
  console.log(
    `📄  ${pestana.de} · ${HOJA} · ${tabla.filas.length} renglones, ${responsables.length} legibles · ` +
      `horas en ${pestana.zona}`,
  );

  const folios = new Set(
    ((await sql`SELECT folio FROM ordenes_trabajo`) as Array<{ folio: string }>).map((r) => r.folio),
  );
  const enErp = (
    (await sql`SELECT folio_ot, correo, activo, slot, fecha FROM ot_responsables`) as Array<{
      folio_ot: string;
      correo: string;
      activo: boolean;
      slot: number;
      fecha: string;
    }>
  ).map(
    (r): ResponsableEnErp => ({
      folio: r.folio_ot,
      correo: r.correo.toLowerCase(),
      activo: r.activo,
      slot: r.slot,
      fecha: new Date(r.fecha),
    }),
  );
  const usuarios = (
    (await sql`SELECT email, iniciales, activo FROM users`) as Array<{
      email: string;
      iniciales: string | null;
      activo: boolean;
    }>
  ).map((u) => ({ correo: u.email.toLowerCase(), iniciales: u.iniciales, activo: u.activo }));

  const plan = planearResponsables({ responsables, folios, enErp, usuarios });
  reportar(plan);
  lista(
    "🚫  Renglones que no se pudieron leer:",
    ilegibles.map((i) => `[fila ${i.fila}] ${i.motivo}`),
  );

  if (REPORTE) {
    writeFileSync(
      REPORTE,
      JSON.stringify({ host: HOST, fuente: pestana.de, hoja: HOJA, zona: pestana.zona, ilegibles, ...plan }, null, 2),
      "utf-8",
    );
    console.log(`\n💾  Reporte en ${REPORTE}`);
  }

  const lote = sentenciasResponsables(sql, plan, USUARIO);
  if (lote.length === 0) {
    console.log("\n✅  No hay nada que escribir.\n");
    return;
  }
  if (!banderas.escribe) {
    console.log(`\n👀  Solo reporte. Para escribir: --aplicar --destino=${destinoSugerido(HOST)}\n`);
    return;
  }

  const { aplicado } = await ejecutarLote(sql, lote, banderas);
  if (!aplicado) {
    console.log(
      `\n✅  Ensayo correcto: las ${lote.length} sentencias se ejecutaron sin error y la\n` +
        "    transacción revirtió. No quedó nada escrito.\n",
    );
    return;
  }
  console.log(
    `\n✅  Aplicado: ${plan.altas.length} activos y ${plan.historial.length} de historial ` +
      `(${lote.length} sentencias).\n`,
  );
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("\n❌ ", msg);
  // Otro proceso ocupó un slot o dio de alta a la misma persona entre el
  // reporte y la escritura: el lote entero revirtió.
  if (/ot_responsables_(slot|correo)_activo_uq/.test(msg)) {
    console.error("\n    Alguien asignó responsables en el ERP mientras corría esto. No quedó nada\n    escrito: vuelve a correrlo y el reporte nuevo ya lo verá.\n");
  }
  process.exit(1);
});
