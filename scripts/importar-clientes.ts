/**
 * Carga el catálogo de clientes —direcciones y contactos— desde la hoja
 * `Clientes` del control, en Google Sheets o en un `.xlsx` exportado.
 *
 * Es lo que le falta al ERP para que la carta de una cotización salga
 * completa. El importador de 2026 (`importar:2026`) escribe la razón social y
 * nada más: `clientes.direccion` está vacía y no hay un solo contacto, así que
 * el bloque del destinatario llega a medias.
 *
 * NO ESCRIBE NADA POR DEFECTO. Sin `--aplicar` solo reporta.
 *
 * La regla: **solo llena lo que está vacío**. Un dato que ya existe y no
 * coincide se reporta y no se toca — pudo corregirlo una persona después de la
 * última carga, y esto no sabe más que ella. Sin `--crear` tampoco crea
 * clientes: una razón social que no está en el ERP se reporta.
 *
 * Los alias de `scripts/alias-clientes.json` valen aquí igual que en
 * `importar:2026`: un nombre que es llave del alias manda sus contactos a la
 * empresa de destino.
 *
 * Uso, desde la raíz del repositorio:
 *   pnpm clientes:importar                                    # solo reporta
 *   pnpm clientes:importar --ensayo  --destino=ep-xxx.neon.tech[/base]
 *   pnpm clientes:importar --aplicar --destino=ep-xxx.neon.tech[/base]
 *
 * Opciones:
 *   --crear             da de alta las empresas de la hoja que no existen en
 *                       el ERP, con sus contactos. Es para una base sin
 *                       catálogo (el ensayo del corte): va ANTES de
 *                       importar:2026, para que ese no cree un cliente por
 *                       cada forma de escribir el nombre
 *   --usuario=<quien>   queda en `created_by` de las empresas (default: importador)
 *   --libro=<id>        la hoja de Google con la pestaña Clientes (el Histórico
 *                       del Apps Script). Sin esto, IMPORT_SHEET_CLIENTES_ID
 *   --archivo=<ruta>    lee un .xlsx en vez de Google Sheets. Con esto no
 *                       hacen falta ni el ID ni credenciales de Google
 *   --hoja=<nombre>     la pestaña a leer (default: Clientes)
 *   --reporte=<ruta>    guarda el reporte en JSON (ponlo fuera del repositorio)
 *   --sobrescribir      reemplaza los datos que ya existen y no coinciden
 *                       (solo con --aplicar; sin esto se reportan y no se tocan)
 *
 * Variables: DATABASE_URL y, opcionalmente, PRODUCTION_DATABASE_HOST. Sin
 * `--archivo`, Google se lee en solo lectura: con GOOGLE_OAUTH_CLIENTE, con el
 * OAuth de desarrollo (`pnpm google:login`); sin ella, con la cuenta de
 * servicio (DRIVE_SERVICE_ACCOUNT_KEY), que necesita acceso a la hoja.
 */
import { config } from "dotenv";
import { readFileSync, writeFileSync } from "node:fs";
import { google } from "googleapis";
import { neon } from "@neondatabase/serverless";
import { LibroExcel } from "../apps/web/src/lib/excel";
import {
  filaDesdeCeldas,
  leerFilas,
  planearCarga,
  sentenciasDelPlan,
  type ClienteEnErp,
  type FilaClienteExcel,
  type Plan,
} from "../apps/web/src/lib/importacion-clientes";
import { destinoSugerido, ejecutarLote, leerBanderas, opcion, verificarDestino } from "./guardas";
import { googleSoloLectura } from "./hoja-apps-script";

config({ path: "apps/web/.env.local" });

const HOJA = opcion("hoja") ?? "Clientes";
const REPORTE = opcion("reporte");
/** Un `.xlsx` exportado de la hoja, para correrlo sin credenciales de Google. */
const ARCHIVO = opcion("archivo");
/** El dominio de la empresa; sale del mismo sitio que lo lee la app. */
const DOMINIO = (process.env.GOOGLE_WORKSPACE_DOMAIN ?? "proyinstelec.mx").toLowerCase();

/**
 * Pisar lo que ya está escrito es una decisión aparte de `--aplicar`.
 *
 * Una corrida con la hoja a medio llenar, o con una versión vieja, revertiría
 * de una pasada todas las correcciones que alguien hizo a mano en el ERP. Que
 * haya que teclearlo convierte el descuido en una decisión. El reporte lista
 * las diferencias siempre, se vaya a escribir o no.
 */
const SOBRESCRIBIR = process.argv.includes("--sobrescribir");

/** Crear empresas también es una decisión aparte: sin ella, las que faltan se reportan. */
const CREAR = process.argv.includes("--crear");
const USUARIO = opcion("usuario") ?? "importador";

/**
 * Los renombres decididos a mano, los mismos que usa `importar:2026`. Se lee
 * el mismo archivo y no una copia, para que las dos cargas no puedan decidir
 * distinto qué empresa es cuál.
 */
const ALIAS: Record<string, string> = Object.fromEntries(
  Object.entries(JSON.parse(readFileSync("scripts/alias-clientes.json", "utf-8")) as Record<string, unknown>).filter(
    (e): e is [string, string] => !e[0].startsWith("_") && typeof e[1] === "string",
  ),
);

const banderas = leerBanderas();

if (!process.env.DATABASE_URL) {
  console.error("❌  Falta DATABASE_URL (apps/web/.env.local)");
  process.exit(1);
}
const SHEET_ID = opcion("libro") ?? process.env.IMPORT_SHEET_CLIENTES_ID;
if (!ARCHIVO && !SHEET_ID) {
  console.error(
    "❌  Falta de dónde leer: --libro=<id> o IMPORT_SHEET_CLIENTES_ID (apps/web/.env.local).\n" +
      "    Es el archivo de Google con la hoja «Clientes», el mismo que usa import:erp.\n" +
      "    O pasa un .xlsx exportado con --archivo=<ruta>.",
  );
  process.exit(1);
}

const sql = neon(process.env.DATABASE_URL);
const HOST = new URL(process.env.DATABASE_URL).host;

// ── La hoja ───────────────────────────────────────────────────────────────────

/**
 * Las dos fuentes entregan lo mismo: una matriz de renglones de texto, de la
 * `A` a la `H`. De ahí en adelante hay un solo lector, `leerFilas`, así que
 * `--archivo` no puede desviarse de lo que hace la corrida contra Sheets.
 *
 * La columna `I` (ASESORIA) no se lee. Qué significa está por confirmar.
 */
function leerDeArchivo(ruta: string): string[][] {
  const libro = LibroExcel.desdeBuffer(readFileSync(ruta));
  // La fila 1 es el encabezado, igual que el rango A2:H de Sheets.
  return libro.filas(HOJA).filter((f) => f.numero >= 2).map((f) => filaDesdeCeldas(f.celdas));
}

/**
 * Por la misma puerta que el resto del ERP (`autenticar`), y solo lectura:
 * cualquier petición que no sea GET se rechaza antes de salir.
 */
async function leerDeSheets(): Promise<string[][]> {
  const auth = await googleSoloLectura("https://www.googleapis.com/auth/spreadsheets.readonly");
  const sheets = google.sheets({ version: "v4", auth });

  // Desde la fila 2: la 1 es el encabezado. El rango es el mismo que lee
  // `import:erp`, para que las dos cargas no puedan desalinearse.
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${HOJA}!A2:H`,
  });
  return (res.data.values ?? []) as string[][];
}

async function leerFuente(): Promise<{
  filas: FilaClienteExcel[];
  ignoradas: number[];
  leidas: number;
  de: string;
}> {
  const valores = ARCHIVO ? leerDeArchivo(ARCHIVO) : await leerDeSheets();
  const { filas, ignoradas } = leerFilas(valores);
  return { filas, ignoradas, leidas: valores.length, de: ARCHIVO ?? "Google Sheets" };
}

// ── Lo que ya hay ─────────────────────────────────────────────────────────────

async function leerBase(): Promise<ClienteEnErp[]> {
  const empresas = (await sql`
    SELECT id, razon_social, razon_normalizada, direccion FROM clientes ORDER BY razon_social
  `) as Array<{
    id: string;
    razon_social: string;
    razon_normalizada: string;
    direccion: string | null;
  }>;

  const personas = (await sql`
    SELECT id, cliente_id, nombre, nombre_normalizado, puesto, telefono, correo, direccion
    FROM contactos
  `) as Array<{
    id: string;
    cliente_id: string;
    nombre: string;
    nombre_normalizado: string;
    puesto: string | null;
    telefono: string | null;
    correo: string | null;
    direccion: string | null;
  }>;

  const porCliente = new Map<string, ClienteEnErp["contactos"]>();
  for (const p of personas) {
    const lista = porCliente.get(p.cliente_id) ?? [];
    lista.push({
      id: p.id,
      nombre: p.nombre,
      nombreNormalizado: p.nombre_normalizado,
      puesto: p.puesto,
      telefono: p.telefono,
      correo: p.correo,
      direccion: p.direccion,
    });
    porCliente.set(p.cliente_id, lista);
  }

  return empresas.map((e) => ({
    id: e.id,
    razonSocial: e.razon_social,
    razonNormalizada: e.razon_normalizada,
    direccion: e.direccion,
    contactos: porCliente.get(e.id) ?? [],
  }));
}

// ── Reporte ───────────────────────────────────────────────────────────────────

const lista = (titulo: string, renglones: string[], nota?: string) => {
  if (renglones.length === 0) return;
  console.log(`\n${titulo}`);
  for (const r of renglones) console.log(`    ${r}`);
  if (nota) console.log(`      ${nota}`);
};

function reportar(plan: Plan, clientes: ClienteEnErp[], ignoradas: number[]): void {
  console.log(`\n🗃️  Contra ${HOST}: ${clientes.length} clientes en el ERP\n`);
  console.log(
    `    ${plan.clientesNuevos.length} empresas nuevas · ` +
      `${plan.direcciones.length} direcciones · ${plan.contactosNuevos.length} contactos nuevos · ` +
      `${plan.contactosActualizados.length} contactos con campos llenados · ` +
      `${plan.diferencias.length} diferencias`,
  );

  lista(
    "🏢  Empresas que se dan de alta (--crear):",
    plan.clientesNuevos.map((c) => `${c.razonSocial}   (filas ${c.filas.join(", ")})`),
  );

  // Se listan siempre: un alias manda contactos a otra empresa, y eso tiene
  // que poder verse antes de escribir.
  lista(
    "🔀  Renglones que van a otra empresa por alias (scripts/alias-clientes.json):",
    plan.porAlias.map((a) => `[${String(a.fila).padStart(4)}] ${a.razonSocial}  →  ${a.destino}`),
  );

  // La del cliente es el respaldo: la que usa el documento cuando no encuentra
  // a la persona. El dato bueno va en cada contacto.
  lista(
    "📍  Dirección de respaldo del cliente (la más repetida entre sus contactos):",
    plan.direcciones.map((d) => `${d.cliente}  [${d.deCuantos} contacto(s)]  →  ${d.direccion}`),
  );

  lista(
    "👤  Contactos que se agregan:",
    plan.contactosNuevos.map(
      (c) =>
        `[${String(c.fila).padStart(4)}] ${c.cliente} · ${c.nombre}${c.puesto ? ` (${c.puesto})` : ""}` +
        (c.direccion ? `
           ${c.direccion}` : ""),
    ),
  );

  lista(
    "✏️   Campos vacíos que se llenan:",
    plan.llenos
      .filter((l) => l.campo !== "dirección")
      .map((l) => `[${String(l.fila).padStart(4)}] ${l.quien} · ${l.campo}: ${l.valor}`),
  );

  // Las diferencias se listan SIEMPRE. Son el resultado más valioso de la
  // corrida: cada una es un dato que alguien va a tener que mirar, y callarlas
  // porque "no se van a escribir" es justo lo que las deja sin resolver.
  lista(
    "⚠️   Diferencias (el ERP ya tiene otro dato):",
    plan.diferencias.map(
      (d) =>
        `[${String(d.fila).padStart(4)}] ${d.quien} · ${d.campo}\n` +
        `           ERP:   ${d.enErp}\n` +
        `           Excel: ${d.enExcel}${d.seEscribe ? "   ← se sobrescribe" : ""}`,
    ),
    // La nota solo aplica a las que de verdad se quedan como están: un empate
    // parcial completa el nombre siempre, y decirle "no se toca" sería falso.
    plan.diferencias.some((d) => !d.seEscribe)
      ? "Las marcadas se quedan como están. Para reemplazarlas: --sobrescribir (además de --aplicar)."
      : "Todas se escriben.",
  );

  lista(
    "❓  Razones sociales de la hoja que no existen en el ERP:",
    plan.sinCliente.map((s) => `${s.razonSocial}   (filas ${s.filas.join(", ")})`),
    "No se crean. Dalas de alta en el ERP, o corre esto con --crear, y vuelve a correrlo.",
  );

  lista(
    "🔁  Renglones repetidos en la hoja (gana el primero):",
    plan.duplicados.map((d) => `[${String(d.fila).padStart(4)}] ${d.quien}  ya venía en la fila ${d.primeraFila}`),
  );

  // Un mismo id con dos razones sociales manda los contactos a clientes
  // distintos sin que nadie lo note: o el id se reusó, o una está mal escrita.
  lista(
    "🧩  Un mismo ID Emp con razones sociales distintas:",
    plan.idsAmbiguos.map(
      (a) => `${a.idEmp}  (filas ${a.filas.join(", ")})\n` + a.razones.map((r) => `           · ${r}`).join("\n"),
    ),
    "El emparejado es por razón social, así que estos quedan en clientes distintos.",
  );

  // Un contacto del cliente no tiene correo nuestro.
  lista(
    `📨  Contactos con correo interno (@${DOMINIO}):`,
    plan.correosInternos.map((c) => `[${String(c.fila).padStart(4)}] ${c.quien}  →  ${c.correo}`),
    "Se cargan igual, pero probablemente sea el correo del asesor.",
  );

  // Aquí no se decide: elegir mal fusiona a dos personas, y agregarlo como
  // nuevo crea el duplicado que la regla viene a evitar.
  lista(
    "🤔  Nombres que podrían ser dos contactos distintos (no se tocan):",
    plan.ambiguos.map(
      (a) => `[${String(a.fila).padStart(4)}] ${a.quien}
           candidatos: ${a.candidatos.join("  |  ")}`,
    ),
    "El renglón se deja pasar. Resuélvelo a mano y vuelve a correr.",
  );

  // Restos de copiar y pegar que, sin esto, acaban impresos en la carta.
  lista(
    "🧹  Limpieza al leer (comillas sueltas):",
    plan.limpiezas.map((l) => `[${String(l.fila).padStart(4)}] ${l.campo}
           ${l.antes}
           ${l.despues}`),
  );

  // Puede ser la misma persona capturada dos veces, o dos que comparten
  // nombre. No se fusionan: decidirlo necesita a alguien que conozca al cliente.
  lista(
    "👥  Posibles duplicados (un nombre contiene al otro):",
    plan.posiblesDuplicados.map(
      (d) => `${d.cliente}
           «${d.nombres[0]}»  y  «${d.nombres[1]}»` +
        (d.filas.length ? `   (filas ${d.filas.join(", ")})` : "   (los dos ya en el ERP)"),
    ),
    "Solo aviso: no se fusiona nada.",
  );

  // Los descartados se nombran, no se cuentan: cada uno es un dato que alguien
  // capturó y que esta carga no puede colocar en ningún cliente.
  const sinRazon = [...ignoradas].sort((a, b) => a - b);
  if (sinRazon.length || plan.ignoradas) {
    console.log(
      `\n🚫  ${sinRazon.length + plan.ignoradas} renglones sin razón social utilizable` +
        (sinRazon.length ? `: filas ${sinRazon.join(", ")}` : "") +
        (plan.ignoradas ? `\n      y ${plan.ignoradas} cuya razón social queda vacía al normalizarla.` : ""),
    );
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const modo = banderas.ensayo
    ? "  (ENSAYO — escribe y revierte)"
    : banderas.aplicar
      ? ""
      : "  (REPORTE — no escribe nada)";
  console.log(`\n🏢  Catálogo de clientes${modo}${CREAR ? " · con --crear: da de alta las empresas que falten" : ""}\n`);
  verificarDestino(
    HOST,
    banderas,
    CREAR ? "Este script da de alta empresas y sus contactos" : "Este script escribe direcciones y contactos de clientes",
  );

  const { filas, ignoradas, leidas, de } = await leerFuente();
  console.log(`📄  ${de} · hoja ${HOJA} · ${leidas} renglones, ${filas.length} con razón social\n`);

  const clientes = await leerBase();
  const plan = planearCarga({
    filas,
    clientes,
    sobrescribir: SOBRESCRIBIR,
    crear: CREAR,
    alias: ALIAS,
    dominioInterno: DOMINIO,
  });
  reportar(plan, clientes, ignoradas);

  if (REPORTE) {
    const contenido = { host: HOST, fuente: de, hoja: HOJA, filasIgnoradas: ignoradas, ...plan };
    writeFileSync(REPORTE, JSON.stringify(contenido, null, 2), "utf-8");
    console.log(`\n💾  Reporte en ${REPORTE}`);
  }

  const lote = sentenciasDelPlan(sql, plan, USUARIO);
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
    `\n✅  Aplicado: ${plan.clientesNuevos.length} empresas nuevas, ` +
      `${plan.direcciones.length} direcciones, ${plan.contactosNuevos.length} contactos nuevos, ` +
      `${plan.contactosActualizados.length} actualizados (${lote.length} sentencias).\n`,
  );
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("\n❌ ", msg);
  // La 0007 agrega `contactos.direccion`. Sin ella, el error de Postgres no
  // dice qué hacer, y lo que hay que hacer es una sola cosa.
  if (/column "direccion" does not exist/i.test(msg)) {
    console.error(
      "\n    Falta la migración 0007 en esta base. Aplícala y vuelve a intentar:\n" +
        "      pnpm db:migrate\n",
    );
  }
  process.exit(1);
});
