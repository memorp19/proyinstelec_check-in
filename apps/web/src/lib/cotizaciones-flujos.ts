import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "../db";
import { cotizaciones, ordenesTrabajo } from "../db/schema";
import { registrarBitacora } from "./bitacora";
import { getConfigErp } from "./config-erp";
import {
  apartarEnvio,
  cambiarEstatus,
  cotPk,
  devolverEnvio,
  getVersion,
  getVigente,
  marcarNoAsignadas,
  pdfDeLaVersion,
  puedeEnviarseAlCliente,
  registrarAprobacion,
  updateCotizacion,
  type Cotizacion,
  type EnvioVisto,
} from "./cotizaciones";
import { contactosParaEnvio, type ClienteEmpresa, type Contacto } from "./clientes";
import {
  avisoDeEncabezado,
  avisoSinPdf,
  cambiosDeEncabezado,
  type FotoDelDocumento,
} from "./cotizador/foto";
import {
  enviarCorreo,
  escaparHtml,
  plantillaCorreo,
  textoAHtml,
  type Adjunto,
  type ResultadoCorreo,
} from "./correo";
import { dominioEmpresa, validarDestinatarios } from "./destinatarios";
import {
  buscarPdfCotizacion,
  ensureCarpetaOT,
  ensureSubcarpetaOCCotizacion,
  subirArchivoErp,
} from "./drive-erp";
import { folioCotizacion, folioOT } from "./folios";
import { esOcGuion, faltaNumeroDeOc } from "./oc-guion";
import { notaParaRevisor } from "./nota-revision";
import { createOT, agregarResponsable, setCarpetaDriveOT } from "./ot";
import { permisosEfectivos } from "./permisos";
import { conPuntoFinal } from "./texto";
import { getUserByEmail, listUsers, type UserProfile } from "./users";

/**
 * Flujos de negocio de cotizaciones (revisión → aprobación → envío → OC → OT),
 * con las reglas y notificaciones del ERP legacy. Los errores de Drive y de
 * correo no abortan la operación principal (regla del legacy): se registran
 * en bitácora y se reportan en el resultado como avisos.
 */

// ── El PDF de la cotización ───────────────────────────────────────────────────

/**
 * El folio con el que DEBE estar nombrado el PDF, calculado desde
 * (numero, anio, version) en vez de leer `cotizacion.folio`.
 *
 * La columna guarda lo que se cargó, que no siempre es el folio canónico: la
 * carga de `app-pruebas` metió 75 folios con "-v1" en vez de "-1". Si el
 * mensaje de error interpolara ese valor, le pediría al equipo generar el PDF
 * con el nombre malo — es decir, invitaría a renombrar los PDF a la convención
 * que este mismo cambio viene a quitar.
 *
 * Por lo mismo sale de aquí **todo** folio que este módulo escriba: los asuntos
 * y cuerpos de los correos, y el detalle de la bitácora. Un correo con "-v1" le
 * enseña al equipo —y al cliente— una convención que ya no existe.
 */
function folioEsperado(cotizacion: Cotizacion): string {
  return folioCotizacion(cotizacion.numero, cotizacion.anio, cotizacion.version);
}

/** Qué PDF había en la carpeta, para que un no-match se pueda diagnosticar. */
function queHabia(nombres: string[]): string {
  if (nombres.length === 0) return "No hay ningún PDF en la carpeta.";
  return `En la carpeta hay: ${nombres.join(", ")}.`;
}

// ── Resolución de personas por permiso (sustituye listas hardcodeadas) ────────

async function usuariosConPermiso(permiso: string): Promise<UserProfile[]> {
  const todos = await listUsers();
  return todos.filter((u) => (permisosEfectivos(u) as string[]).includes(permiso));
}

export async function correosRevisores(): Promise<string[]> {
  return (await usuariosConPermiso("cotizaciones.aprobar")).map((u) => u.email);
}

export async function equipoRemitentes(): Promise<UserProfile[]> {
  return usuariosConPermiso("cotizaciones.enviar");
}

/** Correo del elaborador: match por iniciales o por nombre contra el catálogo. */
export async function correoDeElaborador(elaboro: string): Promise<string | null> {
  const todos = await listUsers();
  const valor = elaboro.trim().toLowerCase();
  const porIniciales = todos.find((u) => u.iniciales?.toLowerCase() === valor);
  if (porIniciales) return porIniciales.email;
  const porNombre = todos.find((u) => u.nombre.toLowerCase() === valor);
  return porNombre?.email ?? null;
}

/**
 * Cómo se le nombra a alguien en un correo: su nombre del catálogo, y el
 * correo **solo** si no hay nombre.
 *
 * Un recuadro firmado "NOTA DE SUPERADMIN@PROYINSTELEC.MX" no dice quién
 * escribió el recado; dice qué cuenta se usó. El revisor necesita lo primero.
 */
export async function nombreDeUsuario(email: string): Promise<string> {
  const usuario = await getUserByEmail(email);
  return usuario?.nombre.trim() || email;
}

const urlSistema = () => process.env.NEXTAUTH_URL ?? "";
/**
 * Un renglón de las tablas de los correos.
 *
 * **Escapa los dos lados.** Casi todo lo que entra aquí lo tecleó alguien —la
 * razón social, el título, las iniciales, el número de orden de compra— y lo
 * que alguien teclea no es marcado: un cliente llamado `Aceros & Cía <MX>`
 * tiene que leerse así, no romper la tabla a media fila.
 *
 * Va en el helper y no en cada llamada a propósito: así no hay forma de
 * agregar un renglón nuevo y olvidarse del escape.
 */
const filaTabla = (etiqueta: string, valor: string) =>
  `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;font-size:13px;">${escaparHtml(etiqueta)}</td><td style="padding:4px 0;color:#111827;font-size:13px;font-weight:bold;">${escaparHtml(valor)}</td></tr>`;

/** Importe con separadores de miles: "1234.5" → "1,234.50". */
export function formatearMonto(monto: string, moneda: "MXN" | "USD"): string {
  const n = Number(monto);
  const cifra = Number.isFinite(n)
    ? n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : monto;
  return `$${cifra} ${moneda}`;
}

/**
 * Filas de importe para los correos. Una por moneda y nunca una suma: los
 * montos en pesos y en dólares son independientes, y totalizarlos exigiría
 * inventar un tipo de cambio. Sin montos capturados no se imprime nada.
 */
function montoParaCorreo(cot: Cotizacion): string {
  return [
    cot.monto_mxn ? filaTabla("Monto MXN", formatearMonto(cot.monto_mxn, "MXN")) : "",
    cot.monto_usd ? filaTabla("Monto USD", formatearMonto(cot.monto_usd, "USD")) : "",
  ].join("");
}

// ── 0. Alta y nueva versión (con carpeta y plantillas de Drive) ───────────────

export async function crearCotizacionCompleta(params: {
  numero: number;
  anio: number;
  cliente: string;
  clienteId?: string;
  titulo: string;
  dirigidaA: string;
  prioridad?: "BAJA" | "MEDIA" | "ALTA";
  elaboro: string;
  fechaEntrega?: string;
  montoMxn?: string | number | null;
  montoUsd?: string | number | null;
  createdBy: string;
}): Promise<{ cotizacion: Cotizacion; avisos: string[] }> {
  const avisos: string[] = [];
  const { createCotizacion } = await import("./cotizaciones");
  const cotizacion = await createCotizacion(params);

  try {
    const { ensureCarpetaCotizacion, copiarPlantillasCotizacion } = await import("./drive-erp");
    const carpeta = await ensureCarpetaCotizacion(params.numero, params.anio);
    await updateCotizacion(params.numero, params.anio, {
      driveFolderId: carpeta.folderId,
      driveFolderUrl: carpeta.folderUrl,
    });
    cotizacion.drive_folder_id = carpeta.folderId;
    cotizacion.drive_folder_url = carpeta.folderUrl;
    await copiarPlantillasCotizacion({
      folderId: carpeta.folderId,
      folio: folioEsperado(cotizacion),
      titulo: cotizacion.titulo,
    });
  } catch (err) {
    avisos.push(`Drive: ${(err as Error).message} (la cotización se creó de todos modos)`);
  }

  await registrarBitacora({
    accion: "COTIZACION_CREADA",
    usuario: params.createdBy,
    referencia: cotPk(cotizacion.numero, cotizacion.anio),
    detalle: folioEsperado(cotizacion),
  });
  return { cotizacion, avisos };
}

export async function crearNuevaVersionCompleta(params: {
  numero: number;
  anio: number;
  prioridad?: "BAJA" | "MEDIA" | "ALTA";
  elaboro?: string;
  createdBy: string;
}): Promise<{ cotizacion: Cotizacion; avisos: string[] }> {
  const avisos: string[] = [];
  const { crearNuevaVersion } = await import("./cotizaciones");
  const cotizacion = await crearNuevaVersion(params);

  // Nuevas copias de las plantillas a la MISMA carpeta (todas las versiones la comparten)
  try {
    const { ensureCarpetaCotizacion, copiarPlantillasCotizacion } = await import("./drive-erp");
    const carpeta = cotizacion.drive_folder_id
      ? { folderId: cotizacion.drive_folder_id }
      : await ensureCarpetaCotizacion(params.numero, params.anio);
    await copiarPlantillasCotizacion({
      folderId: carpeta.folderId,
      folio: folioEsperado(cotizacion),
      titulo: cotizacion.titulo,
    });
  } catch (err) {
    avisos.push(`Drive: ${(err as Error).message}`);
  }

  await registrarBitacora({
    accion: "COTIZACION_NUEVA_VERSION",
    usuario: params.createdBy,
    referencia: cotPk(cotizacion.numero, cotizacion.anio),
    detalle: folioEsperado(cotizacion),
  });
  return { cotizacion, avisos };
}

// ── 1. Enviar a revisión ──────────────────────────────────────────────────────

/**
 * El recuadro de la nota dentro del correo.
 *
 * El aviso de que **no sale en la cotización** va dentro del recuadro, no en
 * la documentación: quien la escribe ve el correo que la lleva, y así nadie
 * usa la nota para decirle algo al cliente.
 *
 * `quien` es el **nombre** de quien la escribió, no su correo (ver
 * `nombreDeUsuario`), y la etiqueta ya no va en `text-transform:uppercase`:
 * lleva dentro un nombre, y un nombre en mayúsculas deja de ser el nombre de
 * nadie —"McAllen" pasa a "MCALLEN"—. De paso, Outlook de escritorio ni
 * siquiera aplica esa regla, así que el mismo correo se veía de dos formas
 * según quién lo abriera.
 */
function recuadroDeNota(nota: string, quien: string): string {
  if (!nota) return "";
  return `<div style="margin:16px 0 0;padding:12px 16px;background:#f3f4f6;border-left:3px solid #1d4ed8;border-radius:6px;">
      <p style="margin:0 0 6px;color:#6b7280;font-size:11px;font-weight:bold;">Nota de ${escaparHtml(quien)}</p>
      <p style="margin:0;color:#111827;font-size:13px;white-space:pre-wrap;">${escaparHtml(nota)}</p>
      <p style="margin:8px 0 0;color:#9ca3af;font-size:11px;">Solo va en este correo: no aparece en la cotización.</p>
    </div>`;
}

/**
 * Manda a revisión **la versión que se indica**, no la vigente.
 *
 * `version` es obligatoria a propósito. Crear una versión nueva no exige
 * ningún estatus, así que dos pueden estar en PROCESO a la vez; con la versión
 * opcional, la ruta del cotizador congelaba la v0 y mandaba a revisión la v1:
 * el revisor recibía una versión que nadie congeló y la congelada se quedaba
 * editable. Exigirla hace que el compilador marque cualquier llamada que no
 * diga sobre cuál opera.
 */
export async function enviarARevision(params: {
  numero: number;
  anio: number;
  version: number;
  usuario: string;
  /** Recado para quien revisa. Opcional, y nunca llega al documento. */
  nota?: string;
}): Promise<{ cotizacion: Cotizacion; avisos: string[] }> {
  const avisos: string[] = [];
  const nota = notaParaRevisor(params.nota);
  const cotizacion = await cambiarEstatus(
    params.numero,
    params.anio,
    "REVISION",
    params.version,
  );
  const folio = folioEsperado(cotizacion);

  await registrarBitacora({
    accion: "COTIZACION_A_REVISION",
    usuario: params.usuario,
    referencia: cotPk(cotizacion.numero, cotizacion.anio),
    detalle: folio,
  });

  // La nota queda registrada aunque el correo falle: es lo que alguien dijo al
  // mandarla, y el correo es solo por dónde viaja.
  if (nota) {
    await registrarBitacora({
      accion: "COTIZACION_NOTA_REVISION",
      usuario: params.usuario,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
      detalle: `${folio} · ${nota}`,
    });
  }

  // Quién firma el recuadro. Se busca solo si hay nota: sin ella nadie firma
  // nada y el catálogo no tiene por qué consultarse.
  const firmaNota = nota ? await nombreDeUsuario(params.usuario) : "";

  // El PDF adjunto. En las armadas en el ERP es el definitivo, que la ruta del
  // cotizador acaba de generar; en las importadas, el que haya en la carpeta
  // (opcional en esta etapa).
  let adjuntos: Adjunto[] | undefined;
  if (cotizacion.drive_folder_id) {
    try {
      const delPdf = await pdfDeLaVersion(cotizacion);
      const { pdf, nombresEnCarpeta } = await buscarPdfCotizacion({
        folderId: cotizacion.drive_folder_id,
        folio,
        pdfDriveId: delPdf.pdfDriveId,
        soloPorId: delPdf.delCotizador,
      });
      if (pdf) {
        adjuntos = [{ filename: pdf.filename, mimeType: "application/pdf", contenido: pdf.contenido }];
      } else {
        avisos.push(
          `No se localizó el PDF en la carpeta; el correo de revisión salió sin adjunto. ${queHabia(nombresEnCarpeta)}`,
        );
      }
    } catch {
      avisos.push("No se pudo leer la carpeta de Drive; el correo de revisión salió sin adjunto");
    }
  }

  // Correo a revisores con acceso directo a la bandeja de revisión
  const revisores = await correosRevisores();
  if (revisores.length === 0) {
    avisos.push("No hay usuarios con permiso cotizaciones.aprobar; nadie recibió el aviso de revisión");
  } else {
    await enviarCorreo({
      para: revisores,
      asunto: `Lista para Revisión · ${folio} · ${cotizacion.cliente}`,
      html: plantillaCorreo({
        titulo: "Cotización lista para revisión",
        cuerpoHtml: `<table>${filaTabla("Folio", folio)}${filaTabla("Cliente", cotizacion.cliente)}${filaTabla("Título", cotizacion.titulo)}${filaTabla("Elaboró", cotizacion.elaboro)}</table>
          ${recuadroDeNota(nota, firmaNota)}
          <p style="margin:16px 0 0;"><a href="${urlSistema()}/erp/revision" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:bold;">Revisar en el sistema</a></p>
          <p style="color:#6b7280;font-size:12px;margin-top:12px;">Desde ahí puedes aprobarla o solicitar una corrección.</p>`,
      }),
      adjuntos,
      registradoPor: params.usuario,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
    });
  }

  // Confirmación al elaborador
  const correoElab = await correoDeElaborador(cotizacion.elaboro);
  if (correoElab && correoElab !== params.usuario) {
    await enviarCorreo({
      para: [correoElab],
      asunto: `Enviada a revisión · ${folio}`,
      html: plantillaCorreo({
        titulo: "Tu cotización fue enviada a revisión",
        cuerpoHtml:
          `<p style="font-size:13px;color:#111827;">${folio} · ${escaparHtml(conPuntoFinal(cotizacion.cliente))} Te avisaremos cuando el revisor la apruebe o pida una corrección.</p>` +
          recuadroDeNota(nota, firmaNota),
      }),
      registradoPor: params.usuario,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
    });
  }

  return { cotizacion, avisos };
}

// ── 2. Aprobar / solicitar corrección (autenticado, permiso cotizaciones.aprobar)

export async function aprobarCotizacion(params: {
  numero: number;
  anio: number;
  aprobadoPor: string;
}): Promise<Cotizacion> {
  const vigente = await getVigente(params.numero, params.anio);
  if (!vigente) throw new Error("Cotización no encontrada");
  if (vigente.estatus !== "REVISION") {
    throw new Error(`La cotización ya no está en revisión (estatus actual: ${vigente.estatus})`);
  }

  await registrarAprobacion({
    numero: params.numero,
    anio: params.anio,
    version: vigente.version,
    aprobadoPor: params.aprobadoPor,
  });
  const folio = folioEsperado(vigente);
  await registrarBitacora({
    accion: "COTIZACION_APROBADA",
    usuario: params.aprobadoPor,
    referencia: cotPk(vigente.numero, vigente.anio),
    detalle: folio,
  });

  const correoElab = await correoDeElaborador(vigente.elaboro);
  if (correoElab) {
    await enviarCorreo({
      para: [correoElab],
      asunto: `Aprobada · ${folio}`,
      html: plantillaCorreo({
        titulo: "Cotización aprobada",
        cuerpoHtml: `<p style="font-size:13px;color:#111827;">${folio} · ${escaparHtml(vigente.cliente)} fue aprobada. Ya puedes enviarla al cliente desde el sistema.</p>`,
      }),
      registradoPor: params.aprobadoPor,
      referencia: cotPk(vigente.numero, vigente.anio),
    });
  }

  return vigente;
}

export async function solicitarCorreccion(params: {
  numero: number;
  anio: number;
  comentario: string;
  usuario: string;
}): Promise<Cotizacion> {
  if (params.comentario.trim().length < 10) {
    throw new Error("El comentario de corrección debe tener al menos 10 caracteres");
  }
  const vigente = await getVigente(params.numero, params.anio);
  if (!vigente) throw new Error("Cotización no encontrada");
  if (vigente.estatus !== "REVISION") {
    throw new Error(`La cotización ya no está en revisión (estatus actual: ${vigente.estatus})`);
  }

  // Sobre la fila que se acaba de validar, no sobre "la vigente de ahora": si
  // entre la lectura y la escritura nació una versión, la corrección caería
  // sobre una que nadie revisó.
  const cotizacion = await cambiarEstatus(
    params.numero,
    params.anio,
    "PROCESO",
    vigente.version,
  );
  const folio = folioEsperado(cotizacion);
  await registrarBitacora({
    accion: "COTIZACION_CORRECCION",
    usuario: params.usuario,
    referencia: cotPk(cotizacion.numero, cotizacion.anio),
    detalle: params.comentario.trim(),
  });

  const correoElab = await correoDeElaborador(cotizacion.elaboro);
  if (correoElab) {
    await enviarCorreo({
      para: [correoElab],
      asunto: `Corrección solicitada · ${folio}`,
      html: plantillaCorreo({
        titulo: "Se solicitó una corrección",
        cuerpoHtml: `<table>${filaTabla("Folio", folio)}${filaTabla("Cliente", cotizacion.cliente)}</table>
          <p style="font-size:13px;color:#111827;margin-top:12px;">La cotización regresó a PROCESO. Comentarios del revisor:</p>
          <blockquote style="border-left:3px solid #d1d5db;margin:8px 0;padding:4px 12px;color:#374151;font-size:13px;">${escaparHtml(params.comentario.trim())}</blockquote>`,
      }),
      registradoPor: params.usuario,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
    });
  }

  return cotizacion;
}

// ── 3. Envío al cliente ───────────────────────────────────────────────────────

export interface DatosEnvio {
  puede: boolean;
  motivo?: string;
  cotizacion: Cotizacion | null;
  empresa: ClienteEmpresa | null;
  contactos: Contacto[];
  sugeridoId: string | null;
  asuntoSugerido: string;
  ccEquipo: string[];
  pdfDisponible: boolean;
  /** Para que la pantalla diga qué correos, además de los contactos, se aceptan. */
  dominioEmpresa: string;
  /** Si se armó en el ERP: su PDF es el definitivo, y se puede generar en REVISION. */
  pdfDelCotizador: boolean;
  /** Qué decir si no hay PDF (`avisoSinPdf`); `null` si lo hay. */
  avisoPdf: string | null;
  /** Si lo vivo del encabezado ya no coincide con lo congelado; `null` si coincide. */
  avisoEncabezado: string | null;
}

/**
 * Lo que imprime el PDF de una versión congelada, o lo vivo si no lo es.
 *
 * El correo al cliente lo usa para que el asunto y el saludo digan lo mismo
 * que el PDF adjunto, aunque alguien haya editado el encabezado después.
 */
function encabezadoDelEnvio(
  cotizacion: Cotizacion,
  foto: FotoDelDocumento | null,
): { cliente: string; titulo: string; dirigidaA: string } {
  return (
    foto?.encabezado ?? {
      cliente: cotizacion.cliente,
      titulo: cotizacion.titulo,
      dirigidaA: cotizacion.dirigida_a,
    }
  );
}

const asuntoPorOmision = (numero: number, cliente: string) =>
  `Cotización PCOTOP-${String(numero).padStart(3, "0")} - ${cliente}`;

export async function datosParaEnvio(params: {
  numero: number;
  anio: number;
  remitente: string;
}): Promise<DatosEnvio> {
  const { puede, motivo, cotizacion } = await puedeEnviarseAlCliente(params.numero, params.anio);
  const base: DatosEnvio = {
    puede,
    motivo,
    cotizacion,
    empresa: null,
    contactos: [],
    sugeridoId: null,
    asuntoSugerido: "",
    ccEquipo: [],
    pdfDisponible: false,
    dominioEmpresa: dominioEmpresa(),
    pdfDelCotizador: false,
    avisoPdf: null,
    avisoEncabezado: null,
  };
  if (!cotizacion) return base;

  // La misma llamada que hace `enviarAlCliente` para validar: lo que se ofrece
  // aquí es exactamente lo que el envío acepta.
  const { empresa, contactos, sugeridoId } = await contactosParaEnvio({
    razonSocial: cotizacion.cliente,
    dirigidaA: cotizacion.dirigida_a,
    clienteId: cotizacion.cliente_id,
  });

  const equipo = await equipoRemitentes();
  const ccEquipo = equipo.map((u) => u.email).filter((e) => e !== params.remitente.toLowerCase());

  // Lo mismo que buscará el envío: en las armadas en el ERP, solo el PDF
  // definitivo; en las importadas, por nombre.
  const delPdf = await pdfDeLaVersion(cotizacion);
  let pdfDisponible = false;
  if (cotizacion.drive_folder_id && (delPdf.pdfDriveId || !delPdf.delCotizador)) {
    try {
      pdfDisponible =
        (
          await buscarPdfCotizacion({
            folderId: cotizacion.drive_folder_id,
            folio: folioEsperado(cotizacion),
            pdfDriveId: delPdf.pdfDriveId,
            soloPorId: delPdf.delCotizador,
          })
        ).pdf != null;
    } catch {
      pdfDisponible = false;
    }
  }

  return {
    ...base,
    empresa,
    contactos,
    sugeridoId,
    asuntoSugerido: asuntoPorOmision(cotizacion.numero, encabezadoDelEnvio(cotizacion, delPdf.foto).cliente),
    ccEquipo,
    pdfDisponible,
    pdfDelCotizador: delPdf.delCotizador,
    avisoPdf: pdfDisponible
      ? null
      : avisoSinPdf({
          delCotizador: delPdf.delCotizador,
          estatus: cotizacion.estatus,
          folio: folioEsperado(cotizacion),
        }),
    avisoEncabezado: delPdf.foto
      ? avisoDeEncabezado(cambiosDeEncabezado(delPdf.foto.encabezado, cotizacion))
      : null,
  };
}

/**
 * Traduce el motivo de no-envío a un mensaje que dice qué configurar. La
 * cotización no avanza en ninguno de estos casos, así que quien lo lea en
 * pantalla necesita saber si es un problema de configuración o de datos.
 */
function motivoNoEnviado(motivo: ResultadoCorreo["motivo"]): string {
  switch (motivo) {
    case "deshabilitado":
      return "El correo está deshabilitado (CORREO_DESHABILITADO=true): la cotización NO se marcó como enviada";
    case "demo":
      return "En modo demo no se envían correos: la cotización NO se marcó como enviada";
    case "sin_destinatarios":
      return "Ningún destinatario tiene correo válido; la cotización NO se marcó como enviada";
    default:
      return "El correo al cliente no pudo enviarse; revisa la bitácora. La cotización NO se marcó como enviada";
  }
}

/** La cotización no se puede enviar todavía: sin aprobación, en PROCESO… */
export class EnvioNoPermitido extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "EnvioNoPermitido";
  }
}

/** Un destinatario no es contacto del cliente ni de la empresa (`validarDestinatarios`). */
export class DestinatariosNoValidos extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "DestinatariosNoValidos";
  }
}

/**
 * La cotización ya no está como la vio la pantalla: alguien más la envió (o
 * el mismo, con un segundo clic), o cambió. No se mandó nada.
 */
export class EnvioDesactualizado extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "EnvioDesactualizado";
  }
}

function mismaFecha(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return new Date(a).getTime() === new Date(b).getTime();
}

function sigueComoSeVio(c: Cotizacion, visto: EnvioVisto): boolean {
  return (
    c.version === visto.version &&
    c.estatus === visto.estatus &&
    mismaFecha(c.fecha_envio, visto.fechaEnvio)
  );
}

/** Por qué no se envió, dicho desde lo que hay ahora. */
function porQueYaNo(actual: Cotizacion | null, visto: EnvioVisto): string {
  if (
    actual &&
    actual.version === visto.version &&
    actual.fecha_envio &&
    !mismaFecha(actual.fecha_envio, visto.fechaEnvio)
  ) {
    return "Ya se envió: no se mandó otro correo. Si quieres reenviarla, cierra y vuelve a abrir el envío.";
  }
  const ahora = actual
    ? ` (ahora está en ${actual.estatus}${actual.version !== visto.version ? `, versión ${actual.version}` : ""})`
    : "";
  return `La cotización cambió mientras tanto${ahora}: no se mandó nada. Cierra y vuelve a abrir el envío.`;
}

/**
 * Manda la cotización al cliente, con el PDF adjunto.
 *
 * El orden importa, y cada paso detiene todo sin haber mandado nada:
 *
 * 1. Que se pueda enviar (aprobada, o un reenvío) y que siga como la vio la
 *    pantalla.
 * 2. A quién: solo contactos del cliente y correos de la empresa, con al
 *    menos un contacto del cliente (`validarDestinatarios`).
 * 3. El PDF, obligatorio.
 * 4. **Apartar el envío** en una sola sentencia (`apartarEnvio`). Si otro
 *    clic llegó antes, aquí se acaba: «ya se envió».
 * 5. El correo. Si no sale, se devuelve lo apartado (`devolverEnvio`).
 *
 * El mensaje llega como **texto** y se escapa aquí, conservando los saltos de
 * línea. Este correo sale de la empresa: nada de lo que se teclea en la
 * pantalla viaja como marcado.
 */
export async function enviarAlCliente(params: {
  numero: number;
  anio: number;
  destinatarios: string[];
  asunto?: string;
  /** Como se tecleó. Vacío: el cuerpo por omisión, con la firma. */
  mensaje?: string;
  telefonoFirma?: string;
  /** Lo que vio la pantalla al abrir el envío. */
  visto: EnvioVisto;
  remitente: { email: string; nombre: string };
}): Promise<{ cotizacion: Cotizacion }> {
  const { puede, motivo, cotizacion } = await puedeEnviarseAlCliente(params.numero, params.anio);
  if (!cotizacion) throw new Error("Cotización no encontrada");
  if (!sigueComoSeVio(cotizacion, params.visto)) {
    throw new EnvioDesactualizado(porQueYaNo(cotizacion, params.visto));
  }
  if (!puede) throw new EnvioNoPermitido(motivo ?? "La cotización no puede enviarse todavía");

  const { contactos } = await contactosParaEnvio({
    razonSocial: cotizacion.cliente,
    dirigidaA: cotizacion.dirigida_a,
    clienteId: cotizacion.cliente_id,
  });
  const revision = validarDestinatarios({
    destinatarios: params.destinatarios,
    correosDelCliente: contactos.map((c) => c.correo ?? ""),
    dominio: dominioEmpresa(),
    cliente: cotizacion.cliente,
  });
  if (!revision.ok) throw new DestinatariosNoValidos(revision.error);

  // PDF obligatorio (regla dura del legacy). En las armadas en el ERP, solo
  // el definitivo, por su id: uno con el mismo nombre en la carpeta puede ser
  // un borrador con números que no son los congelados. En las importadas, por
  // nombre, como siempre.
  if (!cotizacion.drive_folder_id) {
    throw new Error("La cotización no tiene carpeta de Drive; no se localizó el PDF");
  }
  const esperado = folioEsperado(cotizacion);
  const delPdf = await pdfDeLaVersion(cotizacion);
  const sinPdf = () =>
    avisoSinPdf({ delCotizador: delPdf.delCotizador, estatus: cotizacion.estatus, folio: esperado });
  if (delPdf.delCotizador && !delPdf.pdfDriveId) throw new Error(sinPdf());
  const { pdf, nombresEnCarpeta } = await buscarPdfCotizacion({
    folderId: cotizacion.drive_folder_id,
    folio: esperado,
    pdfDriveId: delPdf.pdfDriveId,
    soloPorId: delPdf.delCotizador,
  });
  if (!pdf) {
    throw new Error(delPdf.delCotizador ? sinPdf() : `${sinPdf()} ${queHabia(nombresEnCarpeta)}`);
  }

  const equipo = await equipoRemitentes();
  const cc = equipo.map((u) => u.email).filter((e) => e !== params.remitente.email.toLowerCase());

  // El asunto y el saludo dicen lo mismo que el PDF adjunto: lo congelado, no
  // lo que alguien haya editado en el encabezado después.
  const impreso = encabezadoDelEnvio(cotizacion, delPdf.foto);
  const asunto = params.asunto?.trim() || asuntoPorOmision(cotizacion.numero, impreso.cliente);
  // El mensaje es texto tecleado, como todo lo demás: va escapado, y sus
  // saltos de línea, como `<br/>`. Este correo sale de la empresa.
  const cuerpo = params.mensaje?.trim()
    ? `<p style="font-size:13px;color:#111827;">${textoAHtml(params.mensaje)}</p>`
    : `<p style="font-size:13px;color:#111827;">Estimado(a) ${escaparHtml(impreso.dirigidaA)}:</p>
     <p style="font-size:13px;color:#111827;">Por este medio le hacemos llegar nuestra propuesta económica del proyecto <b>${escaparHtml(impreso.titulo)}</b>, adjunta en PDF.</p>
     <p style="font-size:13px;color:#111827;">Quedamos atentos a sus comentarios.</p>
     <p style="font-size:13px;color:#111827;margin-top:16px;">${escaparHtml(params.remitente.nombre)}<br/>${escaparHtml(params.telefonoFirma ?? "")}<br/>${escaparHtml(params.remitente.email)}</p>`;

  // Apartar el envío ANTES del correo, y en una sola sentencia: es lo que
  // impide que un segundo clic mande otro. Va sobre la versión cuya aprobación
  // se verificó (la aprobación es por versión exacta, regla del legacy):
  // marcar otra sellaría como enviada una versión que nadie aprobó.
  const ahora = new Date();
  const apartado = { numero: params.numero, anio: params.anio, visto: params.visto, ahora };
  if (!(await apartarEnvio(apartado))) {
    throw new EnvioDesactualizado(porQueYaNo(await getVigente(params.numero, params.anio), params.visto));
  }

  // El correo que llega al cliente es el hecho que justifica el estatus
  // ENVIADA. Si no salió, por el motivo que sea (CORREO_DESHABILITADO, demo,
  // un error de Gmail), se devuelve lo apartado: la app no puede afirmar que
  // el cliente la tiene.
  let resultado: ResultadoCorreo;
  try {
    resultado = await enviarCorreo({
      para: revision.para,
      cc,
      asunto,
      html: plantillaCorreo({ titulo: `Cotización ${esperado}`, cuerpoHtml: cuerpo }),
      adjuntos: [{ filename: pdf.filename, mimeType: "application/pdf", contenido: pdf.contenido }],
      registradoPor: params.remitente.email,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
    });
  } catch (err) {
    resultado = { enviado: false, motivo: "error" };
    console.error("[enviarAlCliente] el correo lanzó", err);
  }
  if (!resultado.enviado) {
    if (await devolverEnvio(apartado)) throw new Error(motivoNoEnviado(resultado.motivo));
    // Alguien la movió entre el apartado y ahora (p. ej. registró la OC). No
    // se pisa lo suyo, pero queda dicho: puede estar ENVIADA sin que el
    // cliente la haya recibido.
    await registrarBitacora({
      accion: "COTIZACION_ENVIO_NO_DESHECHO",
      usuario: params.remitente.email,
      referencia: cotPk(cotizacion.numero, cotizacion.anio),
      detalle: `${esperado}: el correo no salió (${resultado.motivo ?? "error"}) y la cotización cambió mientras tanto`,
    });
    throw new Error(
      "El correo al cliente no salió, y la cotización cambió mientras se enviaba, así que no se pudo regresar a como estaba. Revisa su estatus: puede decir ENVIADA sin que el cliente la haya recibido.",
    );
  }

  await registrarBitacora({
    accion: "COTIZACION_ENVIADA",
    usuario: params.remitente.email,
    referencia: cotPk(cotizacion.numero, cotizacion.anio),
    detalle: `${esperado} → ${revision.para.join(", ")}`,
  });

  const actualizada = await getVersion(params.numero, params.anio, cotizacion.version);
  return { cotizacion: actualizada ?? cotizacion };
}

// ── 4. Ingreso de OC → generación de OT ───────────────────────────────────────

/**
 * Núcleo compartido por las dos vías de generación de OT: con orden de compra
 * y sin ella. Una cotización aceptada de palabra genera OT igual; el bloqueo de
 * "una cotización, una OT" vive en `createOT`, que revisa por (numero, anio).
 */
async function generarOT(params: {
  numero: number;
  anio: number;
  /** null = el cliente aceptó sin emitir OC. */
  ordenCompra: string | null;
  /** Versión aceptada. Sin esto se usa la vigente. */
  version?: number;
  responsableCorreo: string;
  areas: string[]; // claves del catálogo de áreas
  adjunto?: { filename: string; mimeType: string; base64: string };
  usuario: string;
}): Promise<{ folioOt: string; avisos: string[] }> {
  const avisos: string[] = [];
  const ordenCompra = params.ordenCompra?.trim() || null;

  // La OC se registra en la versión que el cliente aceptó, que no siempre es la
  // vigente: puede haberse mandado una v1 posterior que el cliente no tomó.
  // Sin `version` se mantiene el comportamiento de antes (la vigente).
  const vigente =
    params.version === undefined
      ? await getVigente(params.numero, params.anio)
      : await getVersion(params.numero, params.anio, params.version);
  if (!vigente) {
    throw new Error(
      params.version === undefined
        ? "Cotización no encontrada"
        : `No existe ${folioCotizacion(params.numero, params.anio, params.version)}`,
    );
  }
  if (vigente.estatus !== "ENVIADA") {
    throw new Error(`Solo se puede generar OT con estatus ENVIADA (actual: ${vigente.estatus})`);
  }
  if (params.areas.length === 0) throw new Error("Selecciona al menos un área");

  // Responsable: debe existir en el catálogo y tener iniciales (cruce con CO, legacy)
  const usuarios = await listUsers();
  const responsable = usuarios.find(
    (u) => u.email.toLowerCase() === params.responsableCorreo.toLowerCase(),
  );
  if (!responsable) throw new Error("El responsable no existe en el catálogo de usuarios");
  if (!responsable.iniciales) {
    throw new Error(
      `${responsable.nombre} no tiene iniciales registradas; captúralas en Admin → Usuarios → ERP antes de asignarle una OT`,
    );
  }

  const config = await getConfigErp();
  const areasValidas = config.areas_ot.filter((a) => params.areas.includes(a.clave));
  if (areasValidas.length === 0) throw new Error("Las áreas seleccionadas no existen en el catálogo");

  const folio = folioOT(params.numero, params.anio, vigente.version);

  // 1) OT en la base (aquí se rechaza la segunda OT de una misma cotización)
  const ot = await createOT({
    numeroCotizacion: params.numero,
    anio: params.anio,
    version: vigente.version,
    ordenCompra,
    cliente: vigente.cliente,
    titulo: vigente.titulo,
    dirigidaA: vigente.dirigida_a,
    areas: areasValidas.map((a) => a.clave),
    createdBy: params.usuario,
  });

  // 2) Primer responsable (la OT admite hasta tres; los demás se agregan después)
  await agregarResponsable({
    folioOt: folio,
    correo: responsable.email,
    area: areasValidas[0]?.nombre,
    asignadoPor: params.usuario,
  });

  // 3) Cotización: OC (si la hay) + folio OT + estatus ASIGNADA
  // Sobre la versión elegida, no sobre la vigente: si no, asignar una v0 movería
  // el estatus de la v1 y la OC quedaría escrita en la cotización equivocada.
  // Las demás versiones se quedan como estaban, en ENVIADA; no se cancelan.
  await updateCotizacion(
    params.numero,
    params.anio,
    { ...(ordenCompra ? { ordenCompra } : {}), folioOt: folio },
    vigente.version,
  );
  await cambiarEstatus(params.numero, params.anio, "ASIGNADA", vigente.version);

  // Las demás que seguían en ENVIADA quedan descartadas: el cliente tomó esta.
  // NO ASIGNADA es terminal — si cambia de opinión, se levanta una cotización
  // nueva, igual que con los cambios y excedentes.
  const descartadas = await marcarNoAsignadas(
    params.numero,
    params.anio,
    vigente.version,
    params.usuario,
  );
  if (descartadas > 0) {
    avisos.push(
      `${descartadas} ${descartadas === 1 ? "versión quedó" : "versiones quedaron"} como NO ASIGNADA`,
    );
  }

  // 4) Drive: carpeta de la OT + adjunto de la OC (errores no abortan — legacy)
  let carpetaUrl: string | undefined;
  try {
    const carpeta = await ensureCarpetaOT({ folioOt: folio, cliente: vigente.cliente, anio: params.anio });
    carpetaUrl = carpeta.folderUrl;
    await setCarpetaDriveOT(ot.folio, {
      folderId: carpeta.folderId,
      folderUrl: carpeta.folderUrl,
    });

    if (params.adjunto) {
      const contenido = Buffer.from(params.adjunto.base64, "base64");
      if (contenido.length > 15 * 1024 * 1024) {
        avisos.push("El adjunto de la OC excede 15MB; no se subió a Drive");
      } else {
        await subirArchivoErp({
          folderId: carpeta.ocFolderId,
          filename: params.adjunto.filename,
          mimeType: params.adjunto.mimeType,
          contenido,
        });
        // Copia en la subcarpeta OC de la cotización
        if (vigente.drive_folder_id) {
          const ocCot = await ensureSubcarpetaOCCotizacion(vigente.drive_folder_id);
          await subirArchivoErp({
            folderId: ocCot,
            filename: params.adjunto.filename,
            mimeType: params.adjunto.mimeType,
            contenido,
          });
        }
      }
    }
  } catch (err) {
    avisos.push(`Drive: ${(err as Error).message} (la OT se creó de todos modos)`);
  }

  // 5) Correo de aviso de nueva OT
  const para = areasValidas.map((a) => a.correo).filter((c): c is string => Boolean(c));
  const ccAreas = config.areas_ot
    .filter((a) => !params.areas.includes(a.clave))
    .map((a) => a.correo)
    .filter((c): c is string => Boolean(c));
  const cc = [...new Set([...ccAreas, ...config.cc_aviso_ot, responsable.email])].filter(
    (c) => !para.includes(c),
  );
  if (para.length === 0 && cc.length === 0) {
    avisos.push("El catálogo de áreas no tiene correos configurados; no se envió el aviso de nueva OT");
  } else {
    await enviarCorreo({
      para: para.length > 0 ? para : cc,
      cc: para.length > 0 ? cc : undefined,
      asunto: `Nueva OT ${folio} · ${vigente.cliente} · ${areasValidas.map((a) => a.nombre).join(", ")}`,
      html: plantillaCorreo({
        titulo: `Nueva Orden de Trabajo ${folio}`,
        cuerpoHtml: `<table>${filaTabla("Folio OT", folio)}${filaTabla("Responsable", `${responsable.nombre} (${responsable.iniciales})`)}${filaTabla("OC", ordenCompra ?? "Sin orden de compra")}${filaTabla("Cotización origen", folioEsperado(vigente))}${filaTabla("Cliente", vigente.cliente)}${filaTabla("Título", vigente.titulo)}${filaTabla("Áreas", areasValidas.map((a) => a.nombre).join(", "))}${montoParaCorreo(vigente)}</table>
        ${carpetaUrl ? `<p style="margin-top:12px;font-size:13px;"><a href="${carpetaUrl}" style="color:#1d4ed8;">Carpeta de la OT en Drive</a></p>` : ""}`,
      }),
      registradoPor: params.usuario,
      referencia: `OT#${ot.folio}`,
    });
  }

  await registrarBitacora({
    accion: "OT_CREADA",
    usuario: params.usuario,
    referencia: `OT#${ot.folio}`,
    detalle: `${folio} desde ${folioEsperado(vigente)} · ${ordenCompra ? `OC ${ordenCompra}` : "sin OC"}`,
  });

  return { folioOt: folio, avisos };
}

/** Ingreso de la orden de compra del cliente → OT. */
export async function ingresarOrdenCompra(params: {
  numero: number;
  anio: number;
  ordenCompra: string;
  /** Versión aceptada por el cliente. Sin esto se usa la vigente. */
  version?: number;
  responsableCorreo: string;
  areas: string[];
  adjunto?: { filename: string; mimeType: string; base64: string };
  usuario: string;
}): Promise<{ folioOt: string; avisos: string[] }> {
  if (!params.ordenCompra.trim()) throw new Error("La orden de compra es obligatoria");
  return generarOT({ ...params, ordenCompra: params.ordenCompra });
}

/**
 * OT de una cotización aceptada sin orden de compra. Mismo flujo salvo la OC:
 * la cotización queda ASIGNADA y la OC se captura después con
 * `registrarOcPosterior`, que escribe en la versión de la OT y actualiza las
 * dos tablas.
 */
export async function generarOTSinOrdenCompra(params: {
  numero: number;
  anio: number;
  /** Versión aceptada por el cliente. Sin esto se usa la vigente. */
  version?: number;
  responsableCorreo: string;
  areas: string[];
  usuario: string;
}): Promise<{ folioOt: string; avisos: string[] }> {
  return generarOT({ ...params, ordenCompra: null });
}


// ── Orden de compra posterior a la asignación ─────────────────────────────────

/**
 * Registra la OC de una cotización que ya está ASIGNADA y ya tiene su OT.
 *
 * Es el caso de negocio que `generarOTSinOrdenCompra` promete y que no estaba
 * implementado: el trabajo se ejecuta porque el cliente lo autorizó de palabra
 * y la orden de compra llega semanas después. Tras la recarga de 2026 son 22
 * cotizaciones en esa situación.
 *
 * No se puede hacer por el flujo normal: `generarOT` exige estatus ENVIADA y
 * volvería a intentar crear la OT, que ya existe — 422 por un lado y 409 por
 * el otro.
 *
 * Escribe en **la versión que tiene la OT**, no en la vigente. No son lo mismo:
 * se puede aceptar la v0 y levantar una v1 después, y entonces la vigente es
 * otra fila. Escribir en la vigente dejaría la OC en una versión que el cliente
 * nunca aceptó, en silencio.
 *
 * Una OC «-» (sin número de OC, del ERP viejo) cuenta como vacía y se
 * reemplaza: si el cliente emite la OC después, se registra aquí y no por
 * «Modificar OC», que pide motivo y otro permiso para algo que no es una
 * corrección.
 */
export async function registrarOcPosterior(params: {
  numero: number;
  anio: number;
  ordenCompra: string;
  usuario: string;
}): Promise<{ version: number; folioOt: string; ordenCompra: string }> {
  const oc = params.ordenCompra.trim();
  if (!oc) throw new Error("La orden de compra es obligatoria");

  // La versión asignada con OT. Si hubiera varias —no debería: hay un índice
  // único por (numero_cotizacion, anio) en `ordenes_trabajo`— se toma la más
  // alta, que es la que el ERP considera vigente entre las asignadas.
  const [asignada] = await getDb()
    .select({
      version: cotizaciones.version,
      folioOt: cotizaciones.folioOt,
      ordenCompra: cotizaciones.ordenCompra,
    })
    .from(cotizaciones)
    .where(
      and(
        eq(cotizaciones.numero, params.numero),
        eq(cotizaciones.anio, params.anio),
        eq(cotizaciones.estatus, "ASIGNADA"),
        isNotNull(cotizaciones.folioOt),
      ),
    )
    .orderBy(desc(cotizaciones.version))
    .limit(1);

  if (!asignada?.folioOt) {
    throw new Error(
      `La cotización ${cotPk(params.numero, params.anio)} no tiene una versión ASIGNADA con orden de trabajo`,
    );
  }
  if (!faltaNumeroDeOc(asignada.ordenCompra)) {
    throw new Error(
      `${folioCotizacion(params.numero, params.anio, asignada.version)} ya tiene la orden de compra ${asignada.ordenCompra}`,
    );
  }

  // Las dos tablas en un solo lote: el driver HTTP de Neon no tiene
  // transacciones interactivas, pero `batch` ejecuta el arreglo como una sola
  // transacción. Importa porque dejar la OC en la cotización y no en la OT
  // —o al revés— deja las dos pantallas contradiciéndose.
  const db = getDb();
  await db.batch([
    db
      .update(cotizaciones)
      .set({ ordenCompra: oc, updatedAt: new Date() })
      .where(
        and(
          eq(cotizaciones.numero, params.numero),
          eq(cotizaciones.anio, params.anio),
          eq(cotizaciones.version, asignada.version),
        ),
      ),
    db
      .update(ordenesTrabajo)
      .set({ ordenCompra: oc, updatedAt: new Date() })
      .where(eq(ordenesTrabajo.folio, asignada.folioOt)),
  ]);

  await registrarBitacora({
    accion: "COTIZACION_OC_POSTERIOR",
    usuario: params.usuario,
    referencia: cotPk(params.numero, params.anio),
    // El «-» que se reemplaza queda dicho: sin esto, la bitácora no distingue
    // una OC que llegó tarde de una que sustituyó al «sin número».
    detalle: `OC registrada después de asignar: ${oc}${esOcGuion(asignada.ordenCompra) ? " (reemplaza «-»)" : ""} (${folioCotizacion(params.numero, params.anio, asignada.version)}, ${asignada.folioOt})`,
  });

  return { version: asignada.version, folioOt: asignada.folioOt, ordenCompra: oc };
}


/** Lo mínimo que explica por qué se cambió una OC ya registrada. */
export const MOTIVO_MINIMO = 5;

/**
 * Corrige una orden de compra YA registrada.
 *
 * Distinto de `registrarOcPosterior`, que llena un hueco: aquí se reescribe un
 * número que ya está en uso para facturar y cobrar. Pasa por errores de captura
 * y por cambios que el cliente hace en planta, y siempre deja en bitácora la OC
 * anterior, la nueva y el motivo — sin eso, un cambio de OC es indistinguible
 * de un error.
 *
 * Escribe sobre la misma versión que tiene la OT, por la misma razón que
 * `registrarOcPosterior`: la vigente puede ser otra.
 */
export async function modificarOcPosterior(params: {
  numero: number;
  anio: number;
  ordenCompra: string;
  motivo: string;
  usuario: string;
}): Promise<{ version: number; folioOt: string; anterior: string; ordenCompra: string }> {
  const oc = params.ordenCompra.trim();
  const motivo = params.motivo.trim();
  if (!oc) throw new Error("La orden de compra es obligatoria");
  if (motivo.length < MOTIVO_MINIMO) {
    throw new Error(
      `El motivo es obligatorio y debe tener al menos ${MOTIVO_MINIMO} caracteres`,
    );
  }

  const [asignada] = await getDb()
    .select({
      version: cotizaciones.version,
      folioOt: cotizaciones.folioOt,
      ordenCompra: cotizaciones.ordenCompra,
    })
    .from(cotizaciones)
    .where(
      and(
        eq(cotizaciones.numero, params.numero),
        eq(cotizaciones.anio, params.anio),
        eq(cotizaciones.estatus, "ASIGNADA"),
        isNotNull(cotizaciones.folioOt),
      ),
    )
    .orderBy(desc(cotizaciones.version))
    .limit(1);

  if (!asignada?.folioOt) {
    throw new Error(
      `La cotización ${cotPk(params.numero, params.anio)} no tiene una versión ASIGNADA con orden de trabajo`,
    );
  }
  // Sin OC previa esto no es una corrección: es un alta, y tiene su propia ruta
  // con su propio permiso. Confundirlas dejaría entrar un alta sin el permiso
  // más alto que esta operación exige.
  if (!asignada.ordenCompra) {
    throw new Error(
      `${folioCotizacion(params.numero, params.anio, asignada.version)} todavía no tiene orden de compra; regístrala en vez de modificarla`,
    );
  }
  const anterior = asignada.ordenCompra;

  const db = getDb();
  await db.batch([
    db
      .update(cotizaciones)
      .set({ ordenCompra: oc, updatedAt: new Date() })
      .where(
        and(
          eq(cotizaciones.numero, params.numero),
          eq(cotizaciones.anio, params.anio),
          eq(cotizaciones.version, asignada.version),
        ),
      ),
    db
      .update(ordenesTrabajo)
      .set({ ordenCompra: oc, updatedAt: new Date() })
      .where(eq(ordenesTrabajo.folio, asignada.folioOt)),
  ]);

  await registrarBitacora({
    accion: "COTIZACION_OC_MODIFICADA",
    usuario: params.usuario,
    referencia: cotPk(params.numero, params.anio),
    detalle: `OC ${anterior} → ${oc} (${folioCotizacion(params.numero, params.anio, asignada.version)}, ${asignada.folioOt}). Motivo: ${motivo}`,
  });

  return { version: asignada.version, folioOt: asignada.folioOt, anterior, ordenCompra: oc };
}
