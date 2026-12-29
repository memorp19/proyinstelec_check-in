/**
 * Llena `cotizaciones.fecha_envio` desde la pestaña «Log Envios» del Histórico
 * del Apps Script: el último envío al cliente de cada versión.
 *
 * El importador de 2026 no escribe `fecha_envio`, porque no está en ningún
 * Control. Las reglas están en `apps/web/src/lib/importacion-envios.ts`.
 *
 * Va DESPUÉS de cualquier `importar:2026 --limpiar`: esa recarga vuelve a crear
 * las cotizaciones del año con `fecha_envio` vacía.
 *
 * NO ESCRIBE NADA POR DEFECTO. Sin `--aplicar` solo reporta.
 *
 * Uso, desde la raíz del repositorio:
 *   pnpm envios:importar                                    # solo reporta
 *   pnpm envios:importar --ensayo  --destino=ep-xxx.neon.tech[/base]
 *   pnpm envios:importar --aplicar --destino=ep-xxx.neon.tech[/base]
 *
 * Opciones:
 *   --libro=<id>       la hoja de Google del Histórico. Sin esto se usa
 *                      IMPORT_SHEET_CLIENTES_ID: es el mismo archivo, el que
 *                      tiene Clientes, Aprobaciones y Log Envios
 *   --archivo=<ruta>   un .xlsx exportado del Histórico, en vez de Google
 *   --hoja=<nombre>    la pestaña (default: Log Envios)
 *   --zona=<IANA>      la zona en la que la hoja guardó las horas. Con Google
 *                      sale del archivo; con --archivo, America/Mexico_City
 *   --usuario=<quien>  queda en la bitácora (default: importador)
 *   --reporte=<ruta>   guarda el plan completo en JSON. Trae clientes y folios
 *                      reales: ponlo fuera del repositorio
 *
 * Google: con GOOGLE_OAUTH_CLIENTE definida usa el OAuth de desarrollo (`pnpm
 * google:login`); sin ella, la cuenta de servicio, que necesita acceso de
 * lectura al Histórico.
 */
import { config } from "dotenv";
import { writeFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { fechaLegible, tablaDesdeMatriz } from "../apps/web/src/lib/importacion-apps-script";
import {
  COLUMNAS_LOG_ENVIOS,
  HOJA_LOG_ENVIOS,
  leerEnvios,
  planearEnvios,
  sentenciasEnvios,
  type EnvioAgrupado,
  type PlanEnvios,
  type VersionEnErp,
} from "../apps/web/src/lib/importacion-envios";
import { destinoSugerido, ejecutarLote, leerBanderas, opcion, verificarDestino } from "./guardas";
import { leerPestana } from "./hoja-apps-script";

config({ path: "apps/web/.env.local" });

const HOJA = opcion("hoja") ?? HOJA_LOG_ENVIOS;
const ARCHIVO = opcion("archivo");
const LIBRO = opcion("libro") ?? process.env.IMPORT_SHEET_CLIENTES_ID ?? null;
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

const version = (g: EnvioAgrupado) => `PCOTOP-${String(g.numero).padStart(3, "0")}-${g.anio} v${g.version}`;
const filas = (g: EnvioAgrupado) => `${g.filas.length === 1 ? "fila" : "filas"} ${g.filas.join(", ")}`;

const lista = (titulo: string, renglones: string[], nota?: string) => {
  if (renglones.length === 0) return;
  console.log(`\n${titulo}`);
  for (const r of renglones) console.log(`    ${r}`);
  if (nota) console.log(`      ${nota}`);
};

function reportar(plan: PlanEnvios): void {
  console.log(
    `\n🗃️  Contra ${HOST}: ${plan.llenar.length} por llenar · ${plan.iguales.length} ya iguales · ` +
      `${plan.distintas.length} con otra fecha · ${plan.sinEnviar.length} sin enviar en el ERP · ` +
      `${plan.dudosos.length} dudosos · ` +
      `${plan.sinVersion.length + plan.sinCotizacion.length} sin cotización en la base`,
  );
  lista(
    "📤  Se llena fecha_envio (hora de México):",
    plan.llenar.map((g) => `${version(g)}  →  ${fechaLegible(g.fechaEnvio)}   (${filas(g)})`),
  );
  lista(
    "⚠️   El ERP ya tiene otra fecha (se queda la del ERP):",
    plan.distintas.map(
      (g) => `${version(g)}   ERP: ${fechaLegible(g.enErp)}   hoja: ${fechaLegible(g.fechaEnvio)}   (${filas(g)})`,
    ),
    "La puso el ERP al enviar. Si la buena es la de la hoja, se corrige a mano.",
  );
  lista(
    "🛑  Para el ERP no se ha enviado (PROCESO o REVISION): no se marca",
    plan.sinEnviar.map((g) => `${version(g)}   estatus ${g.estatus}   (${filas(g)})`),
    "La hoja dice que salió. Revisa el estatus de la cotización antes de volver a correr esto.",
  );
  lista(
    "🔀  Puede ser otra cotización con el mismo número (no se escribe):",
    plan.dudosos.map((g) => `${version(g)}   ${g.motivo}   (${filas(g)})`),
    "La numeración vuelve a empezar cada año. Si sí es la misma, captura la fecha a mano en el ERP.",
  );
  lista(
    "❓  El número existe con ese año, pero no esa versión:",
    plan.sinVersion.map((g) => `${version(g)}   (${filas(g)})`),
  );
  lista(
    "❓  La cotización no está en esta base:",
    plan.sinCotizacion.map((g) => `${version(g)}   (${filas(g)})`),
    "El año es el del día del envío. Si la base es una carga vieja, es normal: falta recargar.",
  );
}

async function main() {
  const modo = banderas.ensayo
    ? "  (ENSAYO — escribe y revierte)"
    : banderas.aplicar
      ? ""
      : "  (REPORTE — no escribe nada)";
  console.log(`\n📤  Fecha de envío desde Log Envios${modo}\n`);
  verificarDestino(HOST, banderas, "Este script llena la fecha de envío de las cotizaciones");

  if (!ARCHIVO && !LIBRO) {
    console.error(
      "❌  Falta de dónde leer: --libro=<id del Histórico>, IMPORT_SHEET_CLIENTES_ID en\n" +
        "    apps/web/.env.local, o --archivo=<.xlsx exportado>.",
    );
    process.exit(1);
  }
  const pestana = await leerPestana({ hoja: HOJA, libro: LIBRO, archivo: ARCHIVO, zona: ZONA });
  const tabla = tablaDesdeMatriz(pestana.matriz, COLUMNAS_LOG_ENVIOS, HOJA);
  const { envios, ilegibles } = leerEnvios(tabla, pestana.zona);
  console.log(
    `📄  ${pestana.de} · ${HOJA} · ${tabla.filas.length} renglones, ${envios.length} legibles · ` +
      `horas en ${pestana.zona}`,
  );

  const anios = [...new Set(envios.map((e) => e.anio))];
  const erp = (
    (await sql`
      SELECT numero, anio, version, estatus, fecha_envio, fecha_solicitud, cliente
        FROM cotizaciones WHERE anio = ANY(${anios})
    `) as Array<{
      numero: number;
      anio: number;
      version: number;
      estatus: string;
      fecha_envio: string | null;
      fecha_solicitud: string | null;
      cliente: string;
    }>
  ).map(
    (r): VersionEnErp => ({
      numero: r.numero,
      anio: r.anio,
      version: r.version,
      estatus: r.estatus,
      fechaEnvio: r.fecha_envio ? new Date(r.fecha_envio) : null,
      fechaSolicitud: r.fecha_solicitud ? new Date(r.fecha_solicitud) : null,
      cliente: r.cliente,
    }),
  );

  const plan = planearEnvios(envios, erp);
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

  const lote = sentenciasEnvios(sql, plan, USUARIO);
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
  console.log(`\n✅  Aplicado: ${plan.llenar.length} versiones con fecha de envío (${lote.length} sentencias).\n`);
}

main().catch((err) => {
  console.error("\n❌ ", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
