/**
 * El armado: la cotización como la edita la pantalla.
 *
 * Entre las filas de la base y la entrada del motor hay una forma intermedia —
 * la que se captura. Trae cosas que al motor no le importan (el id de cada
 * renglón, los bloques del documento, el costo que el catálogo tenía al
 * copiarlo) y le faltan cosas que el motor calcula. Vive aquí, es pura, y de
 * ella salen las otras dos: `entradaDeArmado` para calcular y `filasDeArmado`
 * para guardar.
 *
 * Que el camino a la entrada del motor sea **uno solo** no es casual: dos
 * conversiones distintas de lo mismo se separan en cuanto alguien toca una.
 */
import { bloquesDeDescripcion, descripcionDeBloques, type Bloque } from "./bloques";
import {
  normalizarCondiciones,
  normalizarDocumento,
  type Condiciones,
  type DatosDocumento,
} from "./documento";
import {
  dec,
  montoOpcionalParaGuardar,
  montoParaGuardar,
  type FilaArmado,
  type FilaConcepto,
  type FilaGasto,
  type FilaPartida,
} from "./persistencia";
import type {
  Concepto,
  EntradaCotizacion,
  Esfuerzo,
  Gasto,
  ModoCotizacion,
  Moneda,
  Partida,
  RepartoGastos,
  TipoCambio,
} from "./tipos";

// ── La forma que edita la pantalla ────────────────────────────────────────────

export interface ConceptoArmado {
  id: string;
  /** Del catálogo, o vacío si es un concepto escrito a mano. */
  codigo: string;
  /** Lo que se escribió cuando no hay catálogo detrás. */
  descripcion: string;
  cantidad: number;
  unidad: string;
  costo: number | null;
  /** Lo que el catálogo decía al copiarlo. No se edita en la pantalla. */
  costoCatalogo: number | null;
  utilidadPct: number;
  monedaCosto: Moneda | null;
  /** Solo los estudios. Se captura completo o no se captura. */
  esfuerzo: Esfuerzo | null;
}

export interface PartidaArmada {
  id: string;
  orden: number;
  titulo: string;
  /** El contenido del documento, por bloques. Se guarda como texto marcado. */
  bloques: Bloque[];
  cantidad: number;
  unidad: string;
  ajuste: number;
  precioUnitarioFinal: number | null;
  recibeGastosGenerales: boolean;
  gastoManual: number | null;
  formato: "NORMAL" | "NEGRITAS" | "OCULTO";
  notas: string;
  /** Solo en `POR_PARTIDA`. `null` hereda la de la cotización, en vivo. */
  moneda: Moneda | null;
  /** Solo en `POR_PARTIDA`. `null` hereda el % de la cotización, en vivo; 0 escrito es 0. */
  asesoriaPct: number | null;
  conceptos: ConceptoArmado[];
}

export interface GastoArmado {
  id: string;
  codigo: string;
  descripcion: string;
  cantidad: number;
  costo: number;
  costoCatalogo: number | null;
  utilidadPct: number;
  monedaCosto: Moneda | null;
  /** Vacío = general, se reparte. Con valor, va entero a esa partida. */
  destinoPartidaId: string;
}

export interface Armado {
  numero: number;
  anio: number;
  version: number;
  moneda: Moneda;
  monedaGastos: Moneda;
  reparto: RepartoGastos;
  asesoriaPct: number;
  ivaPct: number;
  tipoCambio: TipoCambio | null;
  /** «Un solo total» o «Totales por partida». */
  modo: ModoCotizacion;
  /** Solo cuenta en `POR_PARTIDA`; se conserva al volver a `GENERAL`. */
  alternativas: boolean;
  condiciones: Condiciones;
  documento: DatosDocumento;
  partidas: PartidaArmada[];
  gastos: GastoArmado[];
}

// ── De las filas de la base al armado ─────────────────────────────────────────

const moneda = (v: string | null | undefined): Moneda | null =>
  v === "MXN" || v === "USD" ? v : null;

function esfuerzoDeFila(c: FilaConcepto): Esfuerzo | null {
  const horasPorDia = dec(c.horas_por_dia);
  const diasPorSemana = dec(c.dias_por_semana);
  const ingenieros = dec(c.ingenieros);
  const semanas = dec(c.semanas);
  const tarifaHora = dec(c.tarifa_hora);
  // Completo o nada: el motor los pide todos a propósito, y media captura
  // daría un número que nadie sabría de dónde salió.
  if (
    horasPorDia === undefined || diasPorSemana === undefined || ingenieros === undefined ||
    semanas === undefined || tarifaHora === undefined
  ) {
    return null;
  }
  return {
    horasPorDia, diasPorSemana, ingenieros, semanas, tarifaHora,
    ...(dec(c.nodos) === undefined ? {} : { nodos: dec(c.nodos) }),
    ...(dec(c.base_nodos) === undefined ? {} : { baseNodos: dec(c.base_nodos) }),
  };
}

export interface FilasArmado {
  armado: FilaArmado & { condiciones?: unknown; documento?: unknown };
  partidas: Array<FilaPartida & { formato?: string | null; notas?: string | null }>;
  conceptos: FilaConcepto[];
  gastos: FilaGasto[];
}

/**
 * Las filas de una versión, convertidas en lo que edita la pantalla.
 *
 * El orden es el de la columna `orden`, no el que haya devuelto la consulta: el
 * documento depende de él y un `SELECT` sin `ORDER BY` no promete nada.
 */
export function armadoDesdeFilas(filas: FilasArmado): { armado: Armado; avisos: string[] } {
  const a = filas.armado;
  const condiciones = normalizarCondiciones(a.condiciones);
  const documento = normalizarDocumento(a.documento);

  const porPartida = new Map<string, ConceptoArmado[]>();
  for (const c of [...filas.conceptos].sort((x, y) => x.orden - y.orden)) {
    const lista = porPartida.get(c.partida_id) ?? [];
    lista.push({
      id: c.id,
      codigo: c.codigo ?? "",
      descripcion: c.descripcion_libre ?? "",
      cantidad: dec(c.cantidad) ?? 0,
      unidad: c.unidad ?? "",
      costo: dec(c.costo) ?? null,
      costoCatalogo: dec(c.costo_catalogo) ?? null,
      utilidadPct: dec(c.utilidad_pct) ?? 0,
      monedaCosto: moneda(c.moneda_costo),
      esfuerzo: esfuerzoDeFila(c),
    });
    porPartida.set(c.partida_id, lista);
  }

  const partidas: PartidaArmada[] = [...filas.partidas]
    .sort((x, y) => x.orden - y.orden)
    .map((p) => ({
      id: p.id,
      orden: p.orden,
      titulo: p.titulo ?? "",
      bloques: bloquesDeDescripcion(p.descripcion),
      cantidad: dec(p.cantidad) ?? 0,
      unidad: p.unidad ?? "servicio",
      ajuste: dec(p.ajuste) ?? 0,
      precioUnitarioFinal: dec(p.precio_unitario_final) ?? null,
      recibeGastosGenerales: p.recibe_gastos_generales,
      gastoManual: dec(p.gasto_manual) ?? null,
      formato: (p.formato as PartidaArmada["formato"]) ?? "NORMAL",
      notas: p.notas ?? "",
      moneda: moneda(p.moneda),
      asesoriaPct: dec(p.asesoria_pct ?? null) ?? null,
      conceptos: porPartida.get(p.id) ?? [],
    }));

  const tipoCambio = dec(a.tipo_cambio);

  return {
    armado: {
      numero: a.numero,
      anio: a.anio,
      version: a.version,
      moneda: moneda(a.moneda) ?? "MXN",
      monedaGastos: moneda(a.moneda_gastos) ?? moneda(a.moneda) ?? "MXN",
      reparto: (a.reparto_gastos as RepartoGastos) ?? "IGUAL",
      asesoriaPct: dec(a.asesoria_pct) ?? 0,
      ivaPct: dec(a.iva_pct) ?? 16,
      tipoCambio:
        tipoCambio === undefined
          ? null
          : {
              valor: tipoCambio,
              origen: a.tipo_cambio_origen === "PREFERENTE" ? "PREFERENTE" : "BANXICO",
              ...(a.tipo_cambio_motivo ? { motivo: a.tipo_cambio_motivo } : {}),
            },
      modo: a.modo === "POR_PARTIDA" ? "POR_PARTIDA" : "GENERAL",
      alternativas: a.alternativas === true,
      condiciones: condiciones.valor,
      documento: documento.valor,
      partidas,
      gastos: [...filas.gastos]
        .sort((x, y) => x.orden - y.orden)
        .map((g) => ({
          id: g.id,
          codigo: g.codigo ?? "",
          descripcion: g.descripcion_libre ?? "",
          cantidad: dec(g.cantidad) ?? 0,
          costo: dec(g.costo) ?? 0,
          costoCatalogo: dec(g.costo_catalogo) ?? null,
          utilidadPct: dec(g.utilidad_pct) ?? 0,
          monedaCosto: moneda(g.moneda_costo),
          destinoPartidaId: g.destino_partida_id ?? "",
        })),
    },
    avisos: [...condiciones.avisos, ...documento.avisos],
  };
}

// ── La moneda de una partida ──────────────────────────────────────────────────

/** En la que cierra la partida: la suya en `POR_PARTIDA`, si la trae; si no, la de la cotización. */
export function monedaDePartida(a: Pick<Armado, "modo" | "moneda">, p: Pick<PartidaArmada, "moneda">): Moneda {
  return (a.modo === "POR_PARTIDA" && p.moneda) || a.moneda;
}

/** Una partida después de cambiar de moneda, y qué se le borró (o `null`). */
export interface PartidaConOtraMoneda {
  partida: PartidaArmada;
  aviso: string | null;
}

/**
 * Lo que le pasa a una partida cuando su moneda efectiva va de `antes` a
 * `despues`. Si no cambia, nada.
 *
 * - **Los costos no se mueven.** Un concepto sin `monedaCosto` está en la
 *   moneda de su partida: si la partida pasa de MXN a USD y el concepto se
 *   queda vacío, sus 10,000 pesos se leen como 10,000 dólares. Antes de
 *   cambiar, los vacíos se fijan en la moneda que tenían.
 * - **El precio final y el ajuste se borran** (decisión del 29 dic). Están en
 *   la moneda de la partida y son decisiones comerciales: 50,000 MXN no pasan
 *   a ser 50,000 USD, ni salen de una conversión. Se avisa qué se borró para
 *   volver a capturarlos.
 */
function aOtraMoneda(p: PartidaArmada, antes: Moneda, despues: Moneda, cambios: Partial<PartidaArmada>): PartidaConOtraMoneda {
  if (antes === despues) return { partida: { ...p, ...cambios }, aviso: null };

  const cifra = (n: number) => `${n.toLocaleString("es-MX", { minimumFractionDigits: 2 })} ${antes}`;
  const borrados: string[] = [];
  if (p.precioUnitarioFinal !== null) borrados.push(`su precio final (${cifra(p.precioUnitarioFinal)})`);
  if (p.ajuste) borrados.push(`su ajuste (${cifra(p.ajuste)})`);
  const nombre = nombreDePartida(p);

  return {
    partida: {
      ...p,
      ...cambios,
      precioUnitarioFinal: null,
      ajuste: 0,
      conceptos: p.conceptos.map((c) => (c.monedaCosto ? c : { ...c, monedaCosto: antes })),
    },
    aviso: borrados.length
      ? `La partida ${nombre} pasó de ${antes} a ${despues}: ${borrados.length > 1 ? "se borraron" : "se borró"} ` +
        `${borrados.join(" y ")}. Vuelve a ${borrados.length > 1 ? "capturarlos" : "capturarlo"} en ${despues}.`
      : null,
  };
}

/** Cómo se nombra una partida en un aviso: su título, o su número si no tiene. */
function nombreDePartida(p: PartidaArmada): string {
  return p.titulo.trim() ? `«${p.titulo.trim()}»` : `${p.orden}`;
}

/** Cambia la moneda de una partida (ver `aOtraMoneda`). */
export function cambiarMonedaDePartida(
  a: Pick<Armado, "modo" | "moneda">,
  p: PartidaArmada,
  nueva: Moneda | null,
): PartidaConOtraMoneda {
  const antes = monedaDePartida(a, p);
  const despues = monedaDePartida(a, { moneda: nueva });
  return aOtraMoneda(p, antes, despues, { moneda: nueva });
}

/**
 * Cambia el modo de la cotización **sin mover ningún precio**.
 *
 * El modo decide la moneda de cada partida: en «Un solo total» todas están en
 * la de la cotización, aunque guarden la suya. Una partida en USD que vuelve a
 * «Un solo total» con la cotización en MXN cambia de moneda igual que si se la
 * cambiaran a mano, y se trata igual: costos fijos, precio final y ajuste
 * borrados con aviso. Lo mismo en sentido contrario.
 */
export function cambiarModo(a: Armado, modo: ModoCotizacion): { armado: Armado; avisos: string[] } {
  return cadaPartidaAOtraMoneda(a, { ...a, modo });
}

/** Pasa por `aOtraMoneda` cada partida cuya moneda cambie de `a` a `despues`. */
function cadaPartidaAOtraMoneda(a: Armado, despues: Armado): { armado: Armado; avisos: string[] } {
  const avisos: string[] = [];
  const partidas = a.partidas.map((p) => {
    const r = aOtraMoneda(p, monedaDePartida(a, p), monedaDePartida(despues, p), {});
    if (r.aviso) avisos.push(r.aviso);
    return r.partida;
  });
  return { armado: { ...despues, partidas }, avisos };
}

/**
 * Cambia la moneda de la cotización **sin mover ningún precio**, en los dos
 * modos (decisión del 29 dic).
 *
 * Toda partida que la hereda —en «Un solo total», todas— cambia de moneda y
 * se trata como si se la cambiaran a mano: costos fijos en la moneda que
 * tenían, precio final y ajuste borrados con aviso. Antes, en «Un solo total»
 * los 10,000 pesos de un concepto pasaban a leerse como 10,000 dólares y el
 * precio final se quedaba con la misma cifra en otra moneda.
 *
 * La moneda de los gastos es aparte y no se toca.
 */
export function cambiarMonedaDeCotizacion(a: Armado, moneda: Moneda): { armado: Armado; avisos: string[] } {
  return cadaPartidaAOtraMoneda(a, { ...a, moneda });
}

/**
 * Cambia la moneda de los gastos **sin mover ningún monto**, con la misma regla
 * que la de la cotización (decisión del 29 dic).
 *
 * - **Los gastos sin moneda propia se fijan en la que tenían**: 5,000 MXN de
 *   viáticos no pasan a ser 5,000 USD; se convierten con el tipo de cambio.
 *   Se avisa de todos los que quedan en la moneda anterior, tengan o no la
 *   moneda escrita: uno fijado en una ida y vuelta anterior también vuelve a
 *   necesitar conversión, y desde ese momento hace falta un tipo de cambio.
 * - **Lo repartido a mano se borra**, como el precio final de una partida: está
 *   en la moneda de los gastos y no tiene columna para guardar otra, así que no
 *   hay cómo conservarlo. Se avisa qué se borró para volver a capturarlo.
 */
export function cambiarMonedaDeGastos(a: Armado, monedaGastos: Moneda): { armado: Armado; avisos: string[] } {
  const antes = a.monedaGastos;
  if (antes === monedaGastos) return { armado: a, avisos: [] };

  const enLaAnterior = a.gastos.filter((g) => (g.monedaCosto ?? antes) === antes).length;
  const aMano = a.partidas.filter((p) => p.gastoManual);
  const cifra = (n: number) => `${n.toLocaleString("es-MX", { minimumFractionDigits: 2 })} ${antes}`;

  const avisos: string[] = [];
  if (enLaAnterior > 0) {
    avisos.push(
      `Los gastos pasaron de ${antes} a ${monedaGastos}: ` +
        (enLaAnterior === 1
          ? `el que está en ${antes} se queda en ${antes} y se convierte`
          : `los ${enLaAnterior} que están en ${antes} se quedan en ${antes} y se convierten`) +
        " con el tipo de cambio.",
    );
  }
  if (aMano.length > 0) {
    avisos.push(
      `Los gastos pasaron de ${antes} a ${monedaGastos}: se borró lo repartido a mano ` +
        `(${aMano.map((p) => `${nombreDePartida(p)}: ${cifra(p.gastoManual ?? 0)}`).join("; ")}). ` +
        `Vuelve a capturarlo en ${monedaGastos}.`,
    );
  }

  return {
    armado: {
      ...a,
      monedaGastos,
      gastos: a.gastos.map((g) => (g.monedaCosto ? g : { ...g, monedaCosto: antes })),
      partidas: a.partidas.map((p) => (p.gastoManual === null ? p : { ...p, gastoManual: null })),
    },
    avisos,
  };
}

/**
 * Suma los avisos nuevos a los que siguen en pantalla. Un cambio sin nada que
 * avisar no se lleva los anteriores: siguen ahí hasta que alguien pulse
 * «Entendido», que es la única forma de saber que se leyeron.
 */
export function juntarAvisos(previos: string[], nuevos: (string | null)[]): string[] {
  const juntos = [...previos];
  for (const a of nuevos) if (a && !juntos.includes(a)) juntos.push(a);
  return juntos;
}

// ── Del armado a la entrada del motor ─────────────────────────────────────────

function conceptoDeArmado(c: ConceptoArmado): Concepto {
  return {
    id: c.id,
    ...(c.codigo ? { codigo: c.codigo } : {}),
    ...(c.descripcion ? { descripcion: c.descripcion } : {}),
    cantidad: c.cantidad,
    ...(c.unidad ? { unidad: c.unidad } : {}),
    ...(c.costo === null ? {} : { costo: c.costo }),
    ...(c.utilidadPct ? { utilidadPct: c.utilidadPct } : {}),
    ...(c.monedaCosto ? { monedaCosto: c.monedaCosto } : {}),
    ...(c.esfuerzo ? { esfuerzo: c.esfuerzo } : {}),
  };
}

function gastoDeArmado(g: GastoArmado): Gasto {
  return {
    id: g.id,
    ...(g.codigo ? { codigo: g.codigo } : {}),
    ...(g.descripcion ? { descripcion: g.descripcion } : {}),
    cantidad: g.cantidad,
    costo: g.costo,
    ...(g.utilidadPct ? { utilidadPct: g.utilidadPct } : {}),
    ...(g.monedaCosto ? { monedaCosto: g.monedaCosto } : {}),
    ...(g.destinoPartidaId ? { destino: { partida: g.destinoPartidaId } } : {}),
  };
}

/**
 * `porPartida`: solo entonces viajan la moneda y el % de la partida. En
 * `GENERAL` se quedan en el armado sin llegar al motor, y la entrada —que se
 * congela como `parametros`— es la misma de siempre.
 */
function partidaDeArmado(p: PartidaArmada, porPartida: boolean): Partida {
  return {
    id: p.id,
    orden: p.orden,
    ...(p.titulo ? { titulo: p.titulo } : {}),
    cantidad: p.cantidad,
    ...(p.unidad ? { unidad: p.unidad } : {}),
    conceptos: p.conceptos.map(conceptoDeArmado),
    ...(p.ajuste ? { ajuste: p.ajuste } : {}),
    ...(p.precioUnitarioFinal === null ? {} : { precioUnitarioFinal: p.precioUnitarioFinal }),
    // La columna es NOT NULL con default `true`: solo viaja cuando es false,
    // que es la excepción que hay que poder ver.
    ...(p.recibeGastosGenerales ? {} : { recibeGastosGenerales: false }),
    ...(p.gastoManual === null ? {} : { gastoManual: p.gastoManual }),
    ...(porPartida && p.moneda ? { moneda: p.moneda } : {}),
    ...(porPartida && p.asesoriaPct !== null ? { asesoriaPct: p.asesoriaPct } : {}),
  };
}

/** Lo que el motor sabe calcular. `baseNodosPorOmision` sale de `config_erp`. */
export function entradaDeArmado(a: Armado, baseNodosPorOmision?: number): EntradaCotizacion {
  const porPartida = a.modo === "POR_PARTIDA";
  return {
    ...(porPartida ? { modo: "POR_PARTIDA" as const, alternativas: a.alternativas === true } : {}),
    moneda: a.moneda,
    monedaGastos: a.monedaGastos,
    reparto: a.reparto,
    asesoriaPct: a.asesoriaPct,
    ivaPct: a.ivaPct,
    ...(a.tipoCambio ? { tipoCambio: a.tipoCambio } : {}),
    ...(baseNodosPorOmision ? { baseNodosPorOmision } : {}),
    partidas: [...a.partidas].sort((x, y) => x.orden - y.orden).map((p) => partidaDeArmado(p, porPartida)),
    gastos: a.gastos.map(gastoDeArmado),
  };
}

/**
 * De las filas de la base a la entrada del motor, pasando por el armado.
 *
 * Es **el** camino: la pantalla calcula sobre lo mismo que calcula el
 * congelado, y el día que cambie la conversión cambia para los dos.
 */
export function entradaDesdeFilas(filas: FilasVersion): EntradaCotizacion {
  return entradaDeArmado(armadoDesdeFilas(filas).armado, filas.baseNodosPorOmision);
}

export interface FilasVersion extends FilasArmado {
  /** De `config_erp`, para los estudios que no capturaron su base. */
  baseNodosPorOmision?: number;
}

// ── Del armado a las filas que se escriben ────────────────────────────────────

export interface FilasParaEscribir {
  armado: {
    moneda: Moneda; monedaGastos: Moneda; repartoGastos: RepartoGastos;
    asesoriaPct: string; ivaPct: string;
    tipoCambio: string | null;
    tipoCambioOrigen: TipoCambio["origen"] | null;
    tipoCambioMotivo: string | null;
    modo: ModoCotizacion; alternativas: boolean;
    condiciones: Condiciones; documento: DatosDocumento;
  };
  partidas: Array<{
    id: string; numero: number; anio: number; version: number; orden: number;
    titulo: string; descripcion: string; cantidad: string; unidad: string;
    ajuste: string; precioUnitarioFinal: string | null; recibeGastosGenerales: boolean;
    gastoManual: string | null; formato: PartidaArmada["formato"]; notas: string | null;
    moneda: Moneda | null; asesoriaPct: string | null;
  }>;
  conceptos: Array<{
    id: string; partidaId: string; numero: number; anio: number; version: number;
    codigo: string | null; descripcionLibre: string | null; cantidad: string; unidad: string | null;
    costo: string | null; costoCatalogo: string | null; utilidadPct: string;
    monedaCosto: Moneda | null;
    horasPorDia: number | null; diasPorSemana: number | null; ingenieros: number | null;
    semanas: number | null; tarifaHora: string | null; nodos: number | null; baseNodos: number | null;
    orden: number;
  }>;
  gastos: Array<{
    id: string; numero: number; anio: number; version: number;
    codigo: string | null; descripcionLibre: string | null; cantidad: string;
    costo: string; costoCatalogo: string | null; utilidadPct: string; monedaCosto: Moneda | null;
    destinoPartidaId: string | null; orden: number;
  }>;
}

/**
 * Los números se escriben como **texto**, con la escala de su columna, y por
 * la misma puerta que todo lo demás: `montoParaGuardar`.
 *
 * Antes esto hacía `toFixed(ESCALA_MONTO)` por su cuenta, que **redondea en
 * silencio** — justo lo que el importador se niega a hacer. Tener la regla en
 * dos lugares es cómo se vuelve a perder un 2,671.885: aquí se lanza igual que
 * allá, y quien guarde un monto imposible se entera al guardarlo.
 */
const monto = montoOpcionalParaGuardar;
const montoReq = (n: number, campo = "El monto"): string =>
  montoParaGuardar(Number.isFinite(n) ? n : 0, campo);
const entero = (n: number | null | undefined): number | null =>
  n === null || n === undefined || !Number.isFinite(n) ? null : Math.trunc(n);

/**
 * Un % de asesoría fuera de 0–100. No es un fallo del servidor: es un dato
 * que no cabe (la columna tiene un CHECK), y hay que decir cuál. La ruta lo
 * responde como 422, igual que `MontoFueraDeEscala`.
 */
export class PorcentajeFueraDeRango extends Error {
  constructor(readonly partida: number, readonly valor: number) {
    super(`La asesoría de la partida ${partida} es ${valor} %: tiene que estar entre 0 y 100.`);
    this.name = "PorcentajeFueraDeRango";
  }
}

function porcentajeDePartida(p: PartidaArmada, orden: number): string | null {
  const v = p.asesoriaPct ?? null;
  if (v !== null && !(v >= 0 && v <= 100)) throw new PorcentajeFueraDeRango(orden, v);
  return monto(v);
}

export function filasDeArmado(a: Armado): FilasParaEscribir {
  const clave = { numero: a.numero, anio: a.anio, version: a.version };

  return {
    armado: {
      moneda: a.moneda,
      monedaGastos: a.monedaGastos,
      repartoGastos: a.reparto,
      asesoriaPct: montoReq(a.asesoriaPct),
      ivaPct: montoReq(a.ivaPct),
      tipoCambio: a.tipoCambio ? monto(a.tipoCambio.valor) : null,
      tipoCambioOrigen: a.tipoCambio ? a.tipoCambio.origen : null,
      tipoCambioMotivo: a.tipoCambio?.motivo?.trim() || null,
      // Lo que llegue de la pantalla se reduce a los dos valores válidos.
      modo: a.modo === "POR_PARTIDA" ? "POR_PARTIDA" : "GENERAL",
      alternativas: a.alternativas === true,
      condiciones: a.condiciones,
      documento: a.documento,
    },
    partidas: a.partidas.map((p, i) => ({
      ...clave,
      id: p.id,
      // El orden se renumera al guardar: la pantalla puede haber movido
      // partidas, y el índice único de (numero, anio, version, orden) no
      // perdona un hueco ni un repetido.
      orden: i + 1,
      titulo: p.titulo,
      descripcion: descripcionDeBloques(p.bloques),
      cantidad: montoReq(p.cantidad),
      unidad: p.unidad || "servicio",
      ajuste: montoReq(p.ajuste),
      precioUnitarioFinal: monto(p.precioUnitarioFinal),
      recibeGastosGenerales: p.recibeGastosGenerales,
      gastoManual: monto(p.gastoManual),
      formato: p.formato,
      notas: p.notas || null,
      moneda: moneda(p.moneda),
      asesoriaPct: porcentajeDePartida(p, i + 1),
    })),
    conceptos: a.partidas.flatMap((p) =>
      p.conceptos.map((c, i) => ({
        ...clave,
        id: c.id,
        partidaId: p.id,
        codigo: c.codigo || null,
        descripcionLibre: c.descripcion || null,
        cantidad: montoReq(c.cantidad),
        unidad: c.unidad || null,
        costo: monto(c.costo),
        costoCatalogo: monto(c.costoCatalogo),
        utilidadPct: montoReq(c.utilidadPct),
        monedaCosto: c.monedaCosto,
        horasPorDia: entero(c.esfuerzo?.horasPorDia),
        diasPorSemana: entero(c.esfuerzo?.diasPorSemana),
        ingenieros: entero(c.esfuerzo?.ingenieros),
        semanas: entero(c.esfuerzo?.semanas),
        tarifaHora: monto(c.esfuerzo?.tarifaHora ?? null),
        nodos: entero(c.esfuerzo?.nodos),
        baseNodos: entero(c.esfuerzo?.baseNodos),
        orden: i + 1,
      })),
    ),
    gastos: a.gastos.map((g, i) => ({
      ...clave,
      id: g.id,
      codigo: g.codigo || null,
      descripcionLibre: g.descripcion || null,
      cantidad: montoReq(g.cantidad),
      costo: montoReq(g.costo),
      costoCatalogo: monto(g.costoCatalogo),
      utilidadPct: montoReq(g.utilidadPct),
      monedaCosto: g.monedaCosto,
      destinoPartidaId: g.destinoPartidaId || null,
      orden: i + 1,
    })),
  };
}

// ── Quién puede editar ────────────────────────────────────────────────────────

/**
 * Si el estatus deja editar la versión.
 *
 * Es la regla del ERP viejo (`COT_04:738`), con un cambio: los importes se
 * congelan al mandar a revisión, así que una versión en `REVISION` ya no se
 * toca aunque el revisor no haya contestado.
 */
export function edicionPorEstatus(estatus: string): { editable: boolean; motivo: string } {
  const e = String(estatus ?? "").trim().toUpperCase();

  if (e === "PROCESO" || e === "") return { editable: true, motivo: "" };

  if (e === "REVISION") {
    return {
      editable: false,
      motivo:
        "Está esperando al revisor y sus importes ya se congelaron. Si pide una " +
        "corrección vuelve a PROCESO y se desbloquea sola.",
    };
  }
  if (e === "ENVIADA" || e === "ASIGNADA" || e === "NO ASIGNADA") {
    return {
      editable: false,
      motivo:
        "El cliente ya tiene esta cotización. Cambiarla aquí dejaría dos versiones " +
        "de lo mismo: la que él recibió y la del sistema. Para cambios, versión nueva.",
    };
  }
  if (e === "CANCELADA") {
    return { editable: false, motivo: "La cotización está cancelada." };
  }
  // Los dependientes son una espera, no un cierre: se siguen editando.
  return { editable: true, motivo: "" };
}

export interface QuienEdita {
  email?: string | null;
  iniciales?: string | null;
  rol?: string;
  es_super_admin?: boolean;
  permisos?: string[];
}

/**
 * Si **esta persona** puede armar **esta cotización**.
 *
 * La arma quien la dio de alta; el gerente de operaciones puede entrar a
 * cualquiera. Y se reconoce a quien la dio de alta por dos caminos, porque hay
 * dos clases de cotización en la base:
 *
 * - `created_by` guarda el correo de quien la creó **en el ERP nuevo**.
 * - `elaboro` guarda las **iniciales**, que es como el ERP viejo identifica
 *   personas y lo único que trajeron las cotizaciones importadas de 2026
 *   (ahí `created_by` dice "importador"). `users.iniciales` tiene índice
 *   único, así que la correspondencia es de uno a uno.
 *
 * Si alguien no tiene iniciales capturadas no se le reconoce por esa vía; es
 * un hueco de datos y la pantalla lo dice en vez de dejarlo pasar.
 */
export function puedeArmar(
  cotizacion: { created_by?: string | null; elaboro?: string | null },
  usuario: QuienEdita | null | undefined,
  tieneTodas: boolean,
): { puede: boolean; motivo: string } {
  if (!usuario) return { puede: false, motivo: "No autorizado" };
  if (tieneTodas) return { puede: true, motivo: "" };

  const correo = (usuario.email ?? "").trim().toLowerCase();
  if (correo && (cotizacion.created_by ?? "").trim().toLowerCase() === correo) {
    return { puede: true, motivo: "" };
  }

  const iniciales = (usuario.iniciales ?? "").trim().toUpperCase();
  if (iniciales && (cotizacion.elaboro ?? "").trim().toUpperCase() === iniciales) {
    return { puede: true, motivo: "" };
  }

  return {
    puede: false,
    motivo:
      `Esta cotización la elaboró ${cotizacion.elaboro || "alguien más"}. ` +
      "Puedes consultarla; para armarla, pídeselo o que te la reasigne el gerente de operaciones.",
  };
}
