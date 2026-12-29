/**
 * Leer y escribir el armado de una versión de cotización.
 *
 * Toda la lógica vive en `src/lib/cotizador/` y es pura; aquí solo están las
 * consultas. El reparto es a propósito: lo que decide números se prueba sin
 * base, y lo que toca la base se lee de un vistazo.
 *
 * **Sin transacciones interactivas** (el driver HTTP de Neon no las tiene). El
 * guardado usa dos pasos y el primero sirve de candado; está explicado en
 * `guardarArmado`.
 */
import { and, asc, eq, exists, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  catServicios,
  cotArmado,
  cotConceptos,
  cotGastos,
  cotImportes,
  cotPartidas,
  cotizaciones,
} from "../db/schema";
import {
  armadoDesdeFilas,
  calcularCotizacion,
  completarDocumento,
  direccionParaLaCarta,
  lineasDeDireccion,
  telefonoParaDocumento,
  textosSugeridos,
  congelar,
  entradaDeArmado,
  detectarDesfases,
  filasDeArmado,
  importeEnLetra,
  montoDeCongelado,
  fotoDelDocumento,
  leerFoto,
  type Armado,
  type Desfase,
  type FotoDelDocumento,
  type ResultadoCotizacion,
  type ServicioCatalogo,
} from "./cotizador";
import { getConfigErp } from "./config-erp";
import { enlaceDelPdfDefinitivo, getVersion, type Cotizacion } from "./cotizaciones";
import { contactoParaCarta } from "./clientes";

// ── Lectura ───────────────────────────────────────────────────────────────────

export interface ArmadoCompleto {
  cotizacion: Cotizacion;
  armado: Armado;
  resultado: ResultadoCotizacion;
  /** Conceptos y gastos cuyo costo ya no es el del catálogo vigente. */
  desfases: Desfase[];
  /** Lo que no se entendió al leer los bloques de jsonb. */
  avisos: string[];
  /**
   * Qué campos del documento llegaron llenos del machote y no de lo guardado.
   * La pantalla lo dice para que nadie confunda una propuesta con un dato que
   * alguien revisó.
   */
  llenadoAutomatico: Array<"contacto" | "textos">;
  /**
   * Si el contacto salió del catálogo de clientes. Es distinto de que se haya
   * llenado algo: sin contacto todavía se puede tomar la dirección de la
   * empresa, y decir "encontrado en el catálogo" entonces sería mentir.
   */
  contactoDelCatalogo: boolean;
  /**
   * Los ids del documento y del PDF que generó el ERP para esta versión.
   *
   * `null` mientras nadie le haya dado a "Ver cotización". Son los que hay
   * que apartar cuando se regenera, y los que el envío al cliente prefiere
   * sobre buscar el PDF por nombre.
   */
  docDriveId: string | null;
  pdfDriveId: string | null;
  /**
   * El enlace al PDF definitivo, si la versión tiene uno que valga
   * (`enlaceDelPdfDefinitivo`). La pantalla lo enseña junto a lo congelado.
   */
  pdfDefinitivoUrl: string | null;
  /** El congelado, si esta versión ya pasó a revisión. */
  congelado: { total: string; letra: string; congeladoAt: string } | null;
  /**
   * La marca de tiempo con la que hay que volver para guardar. Es el bloqueo
   * optimista: si cambió, alguien más guardó mientras tanto.
   */
  actualizadoEn: string | null;
}

/** El catálogo vigente, para proponer costos y detectar desfases. */
export async function catalogoVigente(): Promise<ServicioCatalogo[]> {
  const filas = await getDb()
    .select()
    .from(catServicios)
    .orderBy(asc(catServicios.codigo));

  return filas.map((f) => ({
    codigo: f.codigo,
    descripcion: f.descripcion,
    unidad: f.unidad,
    costo: f.costo === null ? null : Number(f.costo),
    moneda: f.moneda,
    tipo: f.tipo,
    activo: f.activo,
    horasPorDia: f.horasPorDia,
    diasPorSemana: f.diasPorSemana,
    ingenieros: f.ingenieros,
    semanas: f.semanas,
    tarifaHora: f.tarifaHora === null ? null : Number(f.tarifaHora),
    baseNodos: f.baseNodos,
  }));
}

/**
 * Lo que se propone para el documento de esta cotización.
 *
 * El contacto sale del catálogo de clientes; los dos párrafos, del título y la
 * razón social. Es el machote del cotizador viejo: llega escrito y se edita
 * encima. Lo que ya tenga texto no se toca (`completarDocumento`).
 */
async function machoteDelDocumento(cotizacion: Cotizacion) {
  const { empresa, contacto } = await contactoParaCarta({
    razonSocial: cotizacion.cliente,
    dirigidaA: cotizacion.dirigida_a,
  }).catch(() => ({ empresa: null, contacto: null }));

  const [direccion1, direccion2] = lineasDeDireccion(
    direccionParaLaCarta(contacto?.direccion, empresa?.direccion),
  );
  const textos = textosSugeridos(cotizacion.titulo, cotizacion.cliente);

  return {
    /** `true` solo si coincidió un CONTACTO, no si solo se tomó la dirección. */
    encontrado: contacto !== null,
    contacto: contacto
      ? {
          contacto: contacto.nombre,
          direccion1,
          direccion2,
              // Con el formato del documento, como lo hace el ERP viejo:
          // 7751104791 → + (52) 775 110 4791.
          telefono: telefonoParaDocumento(contacto.telefono),
          correo: contacto.correo ?? "",
        }
      : // Sin contacto en el catálogo, la dirección de la empresa todavía sirve.
        { direccion1, direccion2 },
    objeto: textos.objeto,
    alcance: textos.alcance,
  };
}

/** Un armado en blanco, con los valores por omisión de `config_erp`. */
async function armadoNuevo(numero: number, anio: number, version: number): Promise<Armado> {
  const config = await getConfigErp();
  const { CONDICIONES_POR_OMISION, documentoVacio } = await import("./cotizador");
  return {
    numero,
    anio,
    version,
    moneda: "MXN",
    monedaGastos: "MXN",
    reparto: "IGUAL",
    asesoriaPct: config.cotizador.ASESORIA_PCT_DEFAULT,
    ivaPct: 16,
    tipoCambio: null,
    modo: "GENERAL",
    alternativas: false,
    condiciones: { ...CONDICIONES_POR_OMISION },
    documento: documentoVacio(),
    partidas: [],
    gastos: [],
  };
}

/**
 * Todo lo que necesita la pantalla, en una sola llamada.
 *
 * Son seis consultas que siempre se piden juntas; separarlas en seis viajes se
 * nota en una pantalla que además autoguarda.
 */
export async function getArmado(
  numero: number,
  anio: number,
  version: number,
): Promise<ArmadoCompleto | null> {
  const cotizacion = await getVersion(numero, anio, version);
  if (!cotizacion) return null;

  const db = getDb();
  const clave = (t: typeof cotPartidas | typeof cotConceptos | typeof cotGastos) =>
    and(eq(t.numero, numero), eq(t.anio, anio), eq(t.version, version));

  const [encabezado] = await db
    .select()
    .from(cotArmado)
    .where(and(eq(cotArmado.numero, numero), eq(cotArmado.anio, anio), eq(cotArmado.version, version)))
    .limit(1);

  const config = await getConfigErp();

  if (!encabezado) {
    const armado = await armadoNuevo(numero, anio, version);
    const machote = await machoteDelDocumento(cotizacion);
    const { valor, llenados } = completarDocumento(armado.documento, machote);
    armado.documento = valor;

    const resultado = calcularCotizacion(
      entradaDeArmado(armado, config.cotizador.BASE_NODOS_ESTUDIO),
    );
    return {
      cotizacion,
      armado,
      resultado,
      desfases: [],
      avisos: [],
      llenadoAutomatico: llenados,
      contactoDelCatalogo: machote.encontrado,
      // Sin encabezado no hay fila donde guardarlos: nunca se generó nada.
      docDriveId: null,
      pdfDriveId: null,
      pdfDefinitivoUrl: null,
      congelado: null,
      actualizadoEn: null,
    };
  }

  const [partidas, conceptos, gastos, congeladoFila] = await Promise.all([
    db.select().from(cotPartidas).where(clave(cotPartidas)),
    db.select().from(cotConceptos).where(clave(cotConceptos)),
    db.select().from(cotGastos).where(clave(cotGastos)),
    db
      .select()
      .from(cotImportes)
      .where(and(eq(cotImportes.numero, numero), eq(cotImportes.anio, anio), eq(cotImportes.version, version)))
      .limit(1),
  ]);

  const { armado, avisos } = armadoDesdeFilas({
    armado: {
      numero: encabezado.numero,
      anio: encabezado.anio,
      version: encabezado.version,
      moneda: encabezado.moneda,
      moneda_gastos: encabezado.monedaGastos,
      reparto_gastos: encabezado.repartoGastos,
      asesoria_pct: encabezado.asesoriaPct,
      iva_pct: encabezado.ivaPct,
      tipo_cambio: encabezado.tipoCambio,
      tipo_cambio_origen: encabezado.tipoCambioOrigen,
      tipo_cambio_motivo: encabezado.tipoCambioMotivo,
      modo: encabezado.modo,
      alternativas: encabezado.alternativas,
      condiciones: encabezado.condiciones,
      documento: encabezado.documento,
    },
    partidas: partidas.map((p) => ({
      id: p.id,
      orden: p.orden,
      titulo: p.titulo,
      descripcion: p.descripcion,
      cantidad: p.cantidad,
      unidad: p.unidad,
      ajuste: p.ajuste,
      precio_unitario_final: p.precioUnitarioFinal,
      recibe_gastos_generales: p.recibeGastosGenerales,
      gasto_manual: p.gastoManual,
      formato: p.formato,
      notas: p.notas,
      moneda: p.moneda,
      asesoria_pct: p.asesoriaPct,
    })),
    conceptos: conceptos.map((c) => ({
      id: c.id,
      partida_id: c.partidaId,
      codigo: c.codigo,
      descripcion_libre: c.descripcionLibre,
      cantidad: c.cantidad,
      unidad: c.unidad,
      costo: c.costo,
      costo_catalogo: c.costoCatalogo,
      utilidad_pct: c.utilidadPct,
      moneda_costo: c.monedaCosto,
      horas_por_dia: c.horasPorDia,
      dias_por_semana: c.diasPorSemana,
      ingenieros: c.ingenieros,
      semanas: c.semanas,
      tarifa_hora: c.tarifaHora,
      nodos: c.nodos,
      base_nodos: c.baseNodos,
      orden: c.orden,
    })),
    gastos: gastos.map((g) => ({
      id: g.id,
      codigo: g.codigo,
      descripcion_libre: g.descripcionLibre,
      cantidad: g.cantidad,
      costo: g.costo,
      costo_catalogo: g.costoCatalogo,
      utilidad_pct: g.utilidadPct,
      moneda_costo: g.monedaCosto,
      destino_partida_id: g.destinoPartidaId,
      orden: g.orden,
    })),
  });

  // El machote solo entra donde quedó vacío; lo escrito no se pisa.
  const machote = await machoteDelDocumento(cotizacion);
  const { valor, llenados } = completarDocumento(armado.documento, machote);
  armado.documento = valor;

  const resultado = calcularCotizacion(entradaDeArmado(armado, config.cotizador.BASE_NODOS_ESTUDIO));

  // Los desfases se calculan contra el catálogo de HOY: es la pregunta que la
  // pantalla contesta con el aviso de "el catálogo cambió".
  const catalogo = await catalogoVigente();
  const lineas = [
    ...armado.partidas.flatMap((p) =>
      p.conceptos.map((c) => ({ id: c.id, codigo: c.codigo, costo: c.costo, costoCatalogo: c.costoCatalogo })),
    ),
    ...armado.gastos.map((g) => ({
      id: g.id, codigo: g.codigo, costo: g.costo, costoCatalogo: g.costoCatalogo,
    })),
  ];

  const congeladoRow = congeladoFila[0];
  return {
    cotizacion,
    armado,
    resultado,
    docDriveId: encabezado.docDriveId ?? null,
    pdfDriveId: encabezado.pdfDriveId ?? null,
    pdfDefinitivoUrl: enlaceDelPdfDefinitivo({
      estatus: cotizacion.estatus,
      pdfDriveId: encabezado.pdfDriveId ?? null,
      pdfDefinitivoAt: encabezado.pdfDefinitivoAt ?? null,
    }),
    desfases: detectarDesfases(lineas, catalogo),
    avisos,
    llenadoAutomatico: llenados,
    contactoDelCatalogo: machote.encontrado,
    congelado: congeladoRow
      ? {
          total: congeladoRow.total,
          letra: congeladoRow.letra,
          congeladoAt: congeladoRow.congeladoAt.toISOString(),
        }
      : null,
    actualizadoEn: encabezado.updatedAt.toISOString(),
  };
}

// ── Escritura ─────────────────────────────────────────────────────────────────

export class ConflictoDeEdicion extends Error {
  constructor() {
    super("Alguien más guardó esta cotización mientras la editabas.");
    this.name = "ConflictoDeEdicion";
  }
}

/**
 * Guarda el armado completo de una versión.
 *
 * **Dos pasos, y el primero es el candado.** El driver HTTP de Neon no tiene
 * transacciones interactivas, así que no se puede "mirar y luego decidir"
 * dentro de una. Lo que sí se puede es reclamar la versión con **una sola
 * sentencia**: un `UPDATE … WHERE updated_at = <el que traía la pantalla>`.
 * Si no actualiza ningún renglón, alguien más guardó mientras tanto y aquí se
 * acaba — sin haber tocado una sola partida.
 *
 * Reclamada la versión, el resto va en un lote atómico. Dos personas no pueden
 * reclamarla a la vez: el `UPDATE` es atómico y la segunda no encuentra su
 * `updated_at`.
 */
export async function guardarArmado(params: {
  armado: Armado;
  /** Lo que la pantalla leyó. `null` si la versión todavía no existía. */
  actualizadoEn: string | null;
  usuario: string;
}): Promise<{ actualizadoEn: string }> {
  const db = getDb();
  const { armado, actualizadoEn } = params;
  const { numero, anio, version } = armado;
  const filas = filasDeArmado(armado);
  const ahora = new Date();

  const cabecera = { ...filas.armado, updatedAt: ahora };

  let reclamada: Array<{ updatedAt: Date }>;
  if (actualizadoEn === null) {
    // Primera vez. `DO NOTHING` convierte la carrera en "no devolvió renglón",
    // que es el mismo conflicto que el del UPDATE.
    reclamada = await db
      .insert(cotArmado)
      .values({ numero, anio, version, ...cabecera, createdBy: params.usuario })
      .onConflictDoNothing()
      .returning({ updatedAt: cotArmado.updatedAt });
  } else {
    reclamada = await db
      .update(cotArmado)
      .set(cabecera)
      .where(
        and(
          eq(cotArmado.numero, numero),
          eq(cotArmado.anio, anio),
          eq(cotArmado.version, version),
          eq(cotArmado.updatedAt, new Date(actualizadoEn)),
        ),
      )
      .returning({ updatedAt: cotArmado.updatedAt });
  }

  if (reclamada.length === 0) throw new ConflictoDeEdicion();

  // Reclamada la versión, lo de abajo se reemplaza entero en un solo lote.
  // Se borra en orden —gastos, conceptos, partidas— aunque haya cascada: el
  // orden explícito dice qué cuelga de qué sin tener que ir al esquema.
  const clave = (t: typeof cotPartidas | typeof cotConceptos | typeof cotGastos) =>
    and(eq(t.numero, numero), eq(t.anio, anio), eq(t.version, version));

  const borrados = [
    db.delete(cotGastos).where(clave(cotGastos)),
    db.delete(cotConceptos).where(clave(cotConceptos)),
    db.delete(cotPartidas).where(clave(cotPartidas)),
  ] as const;

  const inserciones = [
    ...(filas.partidas.length ? [db.insert(cotPartidas).values(filas.partidas)] : []),
    ...(filas.conceptos.length ? [db.insert(cotConceptos).values(filas.conceptos)] : []),
    ...(filas.gastos.length ? [db.insert(cotGastos).values(filas.gastos)] : []),
  ];

  await db.batch([borrados[0], borrados[1], borrados[2], ...inserciones]);

  return { actualizadoEn: reclamada[0].updatedAt.toISOString() };
}

/**
 * La foto de lo que imprime el documento, tomada ahora (`FotoDelDocumento`).
 *
 * El bloque del documento va ya completado con el machote —es lo que se
 * imprime—, y las direcciones se leen del catálogo en este momento, como las
 * lee «Ver cotización».
 */
export async function tomarFoto(completo: ArmadoCompleto): Promise<FotoDelDocumento> {
  const { empresa, contacto } = await contactoParaCarta({
    razonSocial: completo.cotizacion.cliente,
    dirigidaA: completo.cotizacion.dirigida_a,
  });
  return fotoDelDocumento({
    cotizacion: completo.cotizacion,
    documento: completo.armado.documento,
    direccionContacto: contacto?.direccion,
    direccionCliente: empresa?.direccion,
  });
}

/**
 * Congela los importes de una versión, y la foto de lo que se imprime.
 *
 * Se calcula con el motor, se guarda el resultado completo y se copia el total
 * a la cotización diciendo que vino del cotizador. A partir de aquí la versión
 * no se edita: para cambiar algo se hace una versión nueva. El encabezado de
 * la cotización sí se puede editar, y por eso va en la foto: el PDF sale de
 * ella, no de lo vivo.
 */
export async function congelarVersion(params: {
  numero: number;
  anio: number;
  version: number;
  usuario: string;
}): Promise<{ resultado: ResultadoCotizacion; letra: string; avisos: string[] }> {
  const completo = await getArmado(params.numero, params.anio, params.version);
  if (!completo) throw new Error("No existe esa versión de la cotización");
  const foto = await tomarFoto(completo);

  const config = await getConfigErp();
  const entrada = entradaDeArmado(completo.armado, config.cotizador.BASE_NODOS_ESTUDIO);
  const resultado = calcularCotizacion(entrada);
  const letra = importeEnLetra(resultado.total, resultado.moneda);

  const c = congelar(
    { numero: params.numero, anio: params.anio, version: params.version },
    entrada,
    resultado,
    letra,
    params.usuario,
  );
  const monto = montoDeCongelado(c);

  const db = getDb();
  await db
    .insert(cotImportes)
    .values({
      numero: c.numero,
      anio: c.anio,
      version: c.version,
      congeladoPor: c.congeladoPor,
      resultado: c.resultado,
      parametros: c.parametros,
      moneda: c.moneda,
      subtotal: String(c.subtotal),
      iva: String(c.iva),
      total: String(c.total),
      letra: c.letra,
      foto,
    })
    .onConflictDoUpdate({
      target: [cotImportes.numero, cotImportes.anio, cotImportes.version],
      set: {
        congeladoAt: new Date(),
        congeladoPor: c.congeladoPor,
        resultado: c.resultado,
        parametros: c.parametros,
        moneda: c.moneda,
        subtotal: String(c.subtotal),
        iva: String(c.iva),
        total: String(c.total),
        letra: c.letra,
        foto,
      },
    });

  await db
    .update(cotizaciones)
    .set({
      montoMxn: monto.montoMxn === null ? null : String(monto.montoMxn),
      montoUsd: monto.montoUsd === null ? null : String(monto.montoUsd),
      origenMonto: monto.origenMonto,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(cotizaciones.numero, params.numero),
        eq(cotizaciones.anio, params.anio),
        eq(cotizaciones.version, params.version),
      ),
    );

  return { resultado, letra, avisos: resultado.avisos };
}

/**
 * Lleva al costo del catálogo vigente los conceptos y gastos que se elijan.
 *
 * Escribe solo esos renglones —no reescribe el armado— para no pisar lo que la
 * pantalla tenga sin guardar en otro campo.
 */
export async function actualizarPrecios(params: {
  numero: number;
  anio: number;
  version: number;
  ids: string[];
}): Promise<{ actualizados: number }> {
  if (params.ids.length === 0) return { actualizados: 0 };

  const db = getDb();
  const catalogo = new Map((await catalogoVigente()).map((s) => [s.codigo, s]));
  const clave = (t: typeof cotConceptos | typeof cotGastos) =>
    and(eq(t.numero, params.numero), eq(t.anio, params.anio), eq(t.version, params.version));

  const [conceptos, gastos] = await Promise.all([
    db.select().from(cotConceptos).where(and(clave(cotConceptos), inArray(cotConceptos.id, params.ids))),
    db.select().from(cotGastos).where(and(clave(cotGastos), inArray(cotGastos.id, params.ids))),
  ]);

  const cambios = [
    ...conceptos.flatMap((c) => {
      const costo = c.codigo ? catalogo.get(c.codigo)?.costo : undefined;
      if (costo === undefined || costo === null) return [];
      return [
        db
          .update(cotConceptos)
          .set({ costo: String(costo), costoCatalogo: String(costo) })
          .where(eq(cotConceptos.id, c.id)),
      ];
    }),
    ...gastos.flatMap((g) => {
      const costo = g.codigo ? catalogo.get(g.codigo)?.costo : undefined;
      if (costo === undefined || costo === null) return [];
      return [
        db
          .update(cotGastos)
          .set({ costo: String(costo), costoCatalogo: String(costo) })
          .where(eq(cotGastos.id, g.id)),
      ];
    }),
  ];

  if (cambios.length === 0) return { actualizados: 0 };
  await db.batch([cambios[0], ...cambios.slice(1)]);
  return { actualizados: cambios.length };
}

// ── Los ids del documento generado ────────────────────────────────────────────

/**
 * Guarda dónde quedaron el Doc y el PDF de un **borrador** («Ver cotización»).
 *
 * Una sola sentencia, como todo lo que escribe aquí: el driver HTTP de Neon
 * no tiene transacciones interactivas, y las columnas tienen que moverse
 * juntas o no moverse.
 *
 * Un borrador **no fija la fecha** y **deja de ser definitivo** lo que hubiera:
 * el PDF que se envía al cliente es solo el que sale de lo congelado
 * (`guardarPdfDefinitivo`).
 */
export async function guardarIdsDeDocumento(params: {
  numero: number;
  anio: number;
  version: number;
  docDriveId: string;
  pdfDriveId: string;
}): Promise<void> {
  await getDb()
    .update(cotArmado)
    .set({
      docDriveId: params.docDriveId,
      pdfDriveId: params.pdfDriveId,
      pdfDefinitivoAt: null,
      updatedAt: new Date(),
    })
    .where(claveDeArmado(params));
}

function claveDeArmado(v: { numero: number; anio: number; version: number }) {
  return and(eq(cotArmado.numero, v.numero), eq(cotArmado.anio, v.anio), eq(cotArmado.version, v.version));
}

function claveDeImportes(v: { numero: number; anio: number; version: number }) {
  return and(eq(cotImportes.numero, v.numero), eq(cotImportes.anio, v.anio), eq(cotImportes.version, v.version));
}

// ── El PDF definitivo: lo congelado ───────────────────────────────────────────

/** Lo congelado de una versión: los importes y la foto de lo que se imprime. */
export interface Congelado {
  resultado: ResultadoCotizacion;
  letra: string;
  /** `null` si se congeló antes de que existiera la foto. */
  foto: FotoDelDocumento | null;
}

/** Lo congelado de una versión, o `null` si nunca pasó a revisión desde el cotizador. */
export async function leerCongelado(v: {
  numero: number;
  anio: number;
  version: number;
}): Promise<Congelado | null> {
  const [fila] = await getDb()
    .select({ resultado: cotImportes.resultado, letra: cotImportes.letra, foto: cotImportes.foto })
    .from(cotImportes)
    .where(claveDeImportes(v))
    .limit(1);
  if (!fila) return null;
  return {
    resultado: fila.resultado as ResultadoCotizacion,
    letra: fila.letra,
    foto: leerFoto(fila.foto),
  };
}

/**
 * Guarda la foto de una versión que se congeló antes de que existiera.
 *
 * Solo si sigue sin foto (`WHERE foto IS NULL`): si dos personas generan el
 * PDF a la vez, la primera foto es la que se queda. Devuelve la que quedó.
 */
export async function guardarFoto(params: {
  numero: number;
  anio: number;
  version: number;
  foto: FotoDelDocumento;
}): Promise<FotoDelDocumento> {
  const filas = await getDb()
    .update(cotImportes)
    .set({ foto: params.foto })
    .where(and(claveDeImportes(params), isNull(cotImportes.foto)))
    .returning({ foto: cotImportes.foto });
  if (filas.length > 0) return params.foto;
  return (await leerCongelado(params))?.foto ?? params.foto;
}

/** Otra generación del PDF definitivo de la misma versión guardó primero. */
export class ConflictoDePdf extends Error {
  constructor() {
    super(
      "Alguien más generó el PDF de esta versión al mismo tiempo y se quedó el suyo. " +
        "Recarga para verlo.",
    );
    this.name = "ConflictoDePdf";
  }
}

/**
 * Guarda el PDF **definitivo** de una versión: sus ids, la marca de que es el
 * definitivo y, si el documento la acaba de fijar, la fecha.
 *
 * **Reclama la versión** como `guardarArmado`: `UPDATE … WHERE updated_at =
 * <lo que se leyó antes de generar> RETURNING`. «Generar PDF» está en la
 * bandeja del revisor y en el envío; si dos lo generan a la vez, solo uno
 * escribe y el otro recibe `ConflictoDePdf`, para que mande sus archivos a la
 * papelera. Sin el reclamo, el último pisaría los ids del primero, y el PDF
 * del primero quedaría huérfano en Drive, fuera de toda lista de anteriores.
 *
 * La fecha se escribe en dos lados —el bloque del documento, para que la
 * pantalla la enseñe, y la foto, que es de donde sale el PDF la próxima vez—
 * y por eso va en un `db.batch`, que se aplica entero o no se aplica. La foto
 * solo se toca si el reclamo entró: dentro del lote la segunda sentencia ve
 * la primera, y un `pdf_drive_id` igual al nuestro solo puede ser obra suya.
 */
export async function guardarPdfDefinitivo(params: {
  numero: number;
  anio: number;
  version: number;
  docDriveId: string;
  pdfDriveId: string;
  /** `aaaa-mm-dd`, solo si el documento acaba de fijarla. */
  fecha?: string;
  /** El `updated_at` del armado que se leyó antes de generar (`getArmado`). */
  actualizadoEn: string;
}): Promise<void> {
  const db = getDb();
  const ahora = new Date();
  const ids = {
    docDriveId: params.docDriveId,
    pdfDriveId: params.pdfDriveId,
    pdfDefinitivoAt: ahora,
    updatedAt: ahora,
  };
  const reclamo = and(claveDeArmado(params), eq(cotArmado.updatedAt, new Date(params.actualizadoEn)));

  if (!params.fecha) {
    const reclamada = await db
      .update(cotArmado)
      .set(ids)
      .where(reclamo)
      .returning({ updatedAt: cotArmado.updatedAt });
    if (reclamada.length === 0) throw new ConflictoDePdf();
    return;
  }

  // La fecha vive dentro de bloques `jsonb`, así que se mezcla ahí sin
  // releerlos: `jsonb_set` lo hace en la misma sentencia que lo demás.
  const [reclamada] = await db.batch([
    db
      .update(cotArmado)
      .set({
        ...ids,
        documento: sql`jsonb_set(coalesce(${cotArmado.documento}, '{}'::jsonb), '{fecha}', to_jsonb(${params.fecha}::text), true)`,
      })
      .where(reclamo)
      .returning({ updatedAt: cotArmado.updatedAt }),
    db
      .update(cotImportes)
      .set({
        foto: sql`jsonb_set(${cotImportes.foto}, '{documento,fecha}', to_jsonb(${params.fecha}::text), true)`,
      })
      .where(
        and(
          claveDeImportes(params),
          isNotNull(cotImportes.foto),
          exists(
            db
              .select({ uno: sql`1` })
              .from(cotArmado)
              .where(and(claveDeArmado(params), eq(cotArmado.pdfDriveId, params.pdfDriveId))),
          ),
        ),
      ),
  ]);
  if (reclamada.length === 0) throw new ConflictoDePdf();
}
