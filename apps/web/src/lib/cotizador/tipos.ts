/**
 * Lo que entra y sale del motor de cálculo del cotizador.
 *
 * Todo es serializable: la entrada es lo que el usuario captura y la salida es
 * lo que se dibuja en pantalla y, más adelante, lo que se congela al enviar.
 */

export type Moneda = "MXN" | "USD";

/** Cómo se reparten los gastos generales entre las partidas. */
export type RepartoGastos = "IGUAL" | "PROPORCIONAL" | "MANUAL";

/**
 * Cómo cierra la cotización.
 *
 * - `GENERAL` («Un solo total»): todas las partidas en la moneda de la
 *   cotización, un porcentaje de asesoría y un solo subtotal, IVA y total.
 * - `POR_PARTIDA` («Totales por partida»): cada partida lleva su moneda y su
 *   porcentaje de asesoría, y los totales se agrupan **por moneda** —o **por
 *   partida** si son alternativas—. Es lo que piden la 078 (dólares y pesos),
 *   la 249 (una asesoría distinta en cada partida) y la 280 (dos opciones de
 *   las que el cliente toma una).
 */
export type ModoCotizacion = "GENERAL" | "POR_PARTIDA";

/**
 * De dónde salió el tipo de cambio de ESTA versión.
 *
 * `PREFERENTE` exige motivo: usar un tipo distinto del oficial es una decisión
 * comercial —el banco del cliente, un contrato con tipo pactado— y sin el
 * motivo nadie puede revisarla después.
 */
export interface TipoCambio {
  valor: number;
  origen: "BANXICO" | "PREFERENTE";
  motivo?: string;
}

/**
 * Un estudio que se cotiza por esfuerzo, no por precio de lista (familia AR).
 *
 * Los parámetros se piden COMPLETOS. El catálogo propone unos valores, pero el
 * motor no los va a buscar: recibir la propuesta y decidir si se usa es trabajo
 * de quien arma la cotización, y un cálculo que rellena huecos por su cuenta
 * produce números que nadie sabe de dónde salieron.
 */
export interface Esfuerzo {
  horasPorDia: number;
  diasPorSemana: number;
  ingenieros: number;
  semanas: number;
  tarifaHora: number;
  /**
   * Nodos cotizados. Con nodos, el costo del estudio escala contra
   * `baseNodos`; sin ellos, se multiplica por la cantidad del concepto.
   */
  nodos?: number;
  /** Nodos que cubre el costo base. Por omisión, el de la configuración. */
  baseNodos?: number;
}

export interface Concepto {
  id?: string;
  codigo?: string;
  descripcion?: string;
  cantidad: number;
  unidad?: string;
  /** Costo unitario, en `monedaCosto`. */
  costo?: number;
  /**
   * Utilidad en por ciento, POR CONCEPTO.
   *
   * En la práctica solo se usa en materiales: el catálogo de servicios ya trae
   * su margen dentro —por eso la columna se llama "costo de venta"— y un
   * suministro que se compra a un proveedor entra con su costo real.
   */
  utilidadPct?: number;
  /** Si difiere de la moneda de la cotización, se convierte con el tipo de cambio. */
  monedaCosto?: Moneda;
  esfuerzo?: Esfuerzo;
}

export interface Partida {
  id: string;
  orden?: number;
  titulo?: string;
  cantidad: number;
  unidad?: string;
  conceptos: Concepto[];
  /**
   * Solo en `POR_PARTIDA`: la moneda de ESTA partida. Sin ella, la de la
   * cotización. En `GENERAL` se ignora —se conserva por si se regresa de
   * modo— y todas cierran en la de la cotización.
   */
  moneda?: Moneda;
  /**
   * Solo en `POR_PARTIDA`: el porcentaje de asesoría de ESTA partida.
   *
   * Sin él (`undefined` o `null`) **hereda** el de la cotización. Nunca cae a
   * 0 por omisión: el ERP viejo lo hacía al cambiar de modo y el precio bajaba
   * sin que nadie lo decidiera. Un 0 escrito sí es 0 —las celdas de la 078 no
   * llevan asesoría—.
   */
  asesoriaPct?: number | null;
  /**
   * Ajuste explícito sobre el total de la partida, en la moneda de la
   * partida (la de la cotización en `GENERAL`). Puede ser negativo.
   *
   * Existe porque en los Excel reales estos ajustes viven escondidos dentro de
   * las fórmulas (`+10`, `+55`, `-0.06`). Sacarlos a un campo propio no cambia
   * el número: cambia que se pueda ver y explicar.
   */
  ajuste?: number;
  /**
   * El precio al que se decidió vender, fijado a mano.
   *
   * Cuando está, manda sobre el cálculo y el `ajuste` **se deriva**:
   * `precio × cantidad − total calculado`. No sustituye al ajuste, lo produce
   * — así sigue viéndose de dónde sale la diferencia en vez de aparecer un
   * precio sin explicación.
   */
  precioUnitarioFinal?: number;
  /**
   * `false` saca a la partida del reparto de gastos generales.
   *
   * Es el caso de una partida que trae su propio equipo y sus propios
   * viáticos: cargarle además la parte del gasto general la cobraría dos veces.
   */
  recibeGastosGenerales?: boolean;
  /** Lo que le toca con reparto `MANUAL`, en la moneda de los gastos. */
  gastoManual?: number;
}

/** A quién se le carga un gasto. */
export type DestinoGasto = "GENERAL" | { partida: string };

export interface Gasto {
  id?: string;
  codigo?: string;
  descripcion?: string;
  cantidad: number;
  costo: number;
  utilidadPct?: number;
  monedaCosto?: Moneda;
  /**
   * `GENERAL` (por omisión) se reparte entre las partidas que lo reciben.
   * `{ partida }` lo carga entero a esa partida, sin repartir.
   */
  destino?: DestinoGasto;
}

export interface EntradaCotizacion {
  /** `GENERAL` por omisión. */
  modo?: ModoCotizacion;
  /**
   * Solo en `POR_PARTIDA`: las partidas son **alternativas**, el cliente toma
   * una. Cada partida cierra en su propio bloque y el monto de cada moneda es
   * el de la partida mayor, no la suma: la 280 ofrece la misma transferencia
   * con y sin sensores, y sumarlas cuenta dinero que nunca va a entrar.
   * En `GENERAL` se ignora.
   */
  alternativas?: boolean;
  /**
   * La moneda en la que cierra la cotización. En `POR_PARTIDA` es la de las
   * partidas que no traen la suya, y la de los totales sueltos del resultado.
   */
  moneda: Moneda;
  /** Los gastos llevan la suya: unos viáticos son en pesos aunque se cotice en dólares. */
  monedaGastos?: Moneda;
  tipoCambio?: TipoCambio;
  reparto?: RepartoGastos;
  /**
   * El porcentaje de asesoría. Por omisión 0. En `GENERAL` es uno solo,
   * repartido en proporción al costo; en `POR_PARTIDA`, el que hereda la
   * partida que no trae el suyo.
   */
  asesoriaPct?: number;
  /**
   * El IVA de ESTA versión, en por ciento. Por omisión, el vigente.
   *
   * Se guarda por versión y no se lee de una constante al imprimir: una
   * cotización de hace tres años se reimprime con el IVA que llevaba, no con
   * el de hoy.
   */
  ivaPct?: number;
  /** Nodos que cubre el costo base de un estudio, de la configuración. */
  baseNodosPorOmision?: number;
  partidas: Partida[];
  gastos?: Gasto[];
}

// ── Salida ────────────────────────────────────────────────────────────────────

export interface ConceptoCalculado {
  codigo?: string;
  descripcion?: string;
  cantidad: number;
  unidad?: string;
  /** Costo unitario ya con utilidad y ya convertido a la moneda de la cotización. */
  costoUnitario: number;
  importe: number;
  /**
   * El importe **sin la utilidad**: lo que el concepto cuesta de verdad.
   *
   * `importe` sale de `costo × (1 + utilidadPct/100)`, así que la utilidad
   * entra ahí y no vuelve a salir. Para el panel interno hace falta el costo
   * limpio, y para pintar la utilidad como renglón propio hace falta la
   * diferencia: `importe − importeNeto`.
   *
   * Opcional porque un `resultado` congelado antes de este campo no lo trae.
   */
  importeNeto?: number;
  /** `FIJO`, `ESFUERZO` o `NODOS`. */
  forma: "FIJO" | "ESFUERZO" | "NODOS";
  /** Horas totales, solo en los estudios. */
  horas?: number;
}

export interface GastoCalculado {
  codigo?: string;
  descripcion?: string;
  cantidad: number;
  /** En la moneda de los gastos, antes de convertir. */
  importe: number;
  destino: DestinoGasto;
}

export interface PartidaCalculada {
  id: string;
  orden: number;
  titulo?: string;
  cantidad: number;
  unidad?: string;
  /**
   * La moneda de TODOS los importes de esta partida. En `GENERAL`, la de la
   * cotización.
   *
   * Opcional, como los demás campos nuevos: un `resultado` congelado antes de
   * que existiera no la trae, y ahí es la del resultado.
   */
  moneda?: Moneda;
  /** El porcentaje de asesoría que se le aplicó: el suyo o el heredado. Opcional por lo mismo. */
  asesoriaPct?: number;
  conceptos: ConceptoCalculado[];
  /** Suma de los conceptos, **con** la utilidad de cada uno. */
  costoConceptos: number;
  /** Lo que le tocó de gastos, ya convertido. */
  gastoAsignado: number;
  /**
   * Conceptos **con su utilidad** + gastos, sin asesoría.
   *
   * Es el equivalente del `costoDirecto` del ERP viejo
   * (`COT_03_CatalogoServicios.gs:401`), que también se arma sobre el costo
   * con margen. **No es lo que cuesta hacer la partida** — para eso está
   * `costoNeto`—, y no se toca: va dentro del `resultado` que se congela en
   * `cot_importes`, y cambiarle el significado haría incomparables las
   * cotizaciones ya congeladas con las nuevas.
   */
  costoTotal: number;
  /**
   * Lo que **de verdad** cuesta hacer la partida: conceptos sin utilidad más
   * gastos. Es el número contra el que se mide el margen en el panel interno.
   *
   * Opcional por lo mismo que el de `ResultadoCotizacion`: una versión
   * congelada antes de este campo no lo trae.
   */
  costoNeto?: number;
  /** La utilidad de los conceptos de la partida. Opcional, igual que `costoNeto`. */
  utilidadConceptos?: number;
  asesoria: number;
  /** Derivado cuando la partida trae precio final; capturado en los demás casos. */
  ajuste: number;
  /** `true` si el ajuste salió de un precio final fijado a mano. */
  ajusteDerivado: boolean;
  /** `costoTotal + asesoria + ajuste`. */
  total: number;
  /** `total / cantidad`, redondeado. Es lo que ve el cliente. */
  precioUnitario: number;
  /** `precioUnitario × cantidad`. Lo que suma al subtotal. */
  importe: number;
}

/**
 * Un bloque de totales: lo que en el documento cierra con su propio subtotal,
 * IVA, total y letra.
 *
 * En `GENERAL` hay uno. En `POR_PARTIDA`, uno por moneda —con todas las
 * partidas de esa moneda, como la 078— o, si las partidas son alternativas,
 * uno por partida, como la 280.
 */
export interface BloqueDeTotales {
  moneda: Moneda;
  /** Los ids de sus partidas, en el orden del documento. */
  partidas: string[];
  /** La suma de los importes de sus partidas. */
  subtotal: number;
  /** Sobre el subtotal del bloque: es el IVA que se imprime debajo de él. */
  iva: number;
  total: number;
}

/**
 * Lo que cuenta de una cotización en cada moneda, con IVA. `null` si no tiene
 * partidas en esa moneda: vacío no es cero.
 *
 * Son dos importes independientes y nunca se suman entre sí —sumarlos exigiría
 * inventar un tipo de cambio—. Es lo que se copia a `monto_mxn` y `monto_usd`.
 */
export type MontosPorMoneda = Record<Moneda, number | null>;

export interface ResultadoCotizacion {
  /** `GENERAL` si falta: un `resultado` congelado antes del modo por partida no lo trae. */
  modo?: ModoCotizacion;
  /** `true` solo en `POR_PARTIDA` con la marca de alternativas. Opcional por lo mismo que `modo`. */
  alternativas?: boolean;
  /**
   * La moneda de los totales sueltos de abajo.
   *
   * En `POR_PARTIDA` no hay un total único, y esos campos describen **el
   * bloque que cuenta en la moneda de la cotización**: el de su moneda, o la
   * partida mayor de esa moneda si son alternativas (si no hay partidas en
   * esa moneda, la primera que haya). Así, lo que todavía lee el total suelto
   * nunca suma dólares con pesos ni alternativas entre sí. Lo completo está en
   * `bloques` y `montos`.
   */
  moneda: Moneda;
  /** El porcentaje de IVA con el que se calculó. */
  ivaPct: number;
  partidas: PartidaCalculada[];
  gastos: GastoCalculado[];
  /**
   * Conceptos **con su utilidad** + gastos, sin asesoría. El `costoDirecto`
   * del ERP viejo. Ver `PartidaCalculada.costoTotal`.
   *
   * Este y los demás importes sueltos (`costoNeto`, `utilidadConceptos`,
   * `asesoria`) suman las partidas del mismo bloque que `subtotal`: en
   * `GENERAL`, todas; en `POR_PARTIDA`, las del bloque que cuenta (ver
   * `moneda`). Nunca mezclan monedas.
   */
  costoTotal: number;
  /**
   * Lo que de verdad cuesta hacer el trabajo: conceptos sin utilidad más
   * gastos. Es el número del panel interno.
   *
   * **Opcional a propósito.** Un `resultado` congelado antes de que existiera
   * este campo no lo trae, y el panel tiene que notarlo en vez de pintar un
   * margen calculado sobre un costo que no es. Ver `ResultadoCotizacion` en
   * `cot_importes`.
   */
  costoNeto?: number;
  /** La utilidad de los conceptos de todas las partidas. Opcional, igual que `costoNeto`. */
  utilidadConceptos?: number;
  /** Total de los gastos, en la moneda de los gastos. */
  totalGastos: number;
  asesoriaPct: number;
  /** Lo que de verdad se repartió, que puede diferir un centavo del nominal. */
  asesoria: number;
  /** Suma de los importes. Es lo que ve el cliente. */
  subtotal: number;
  iva: number;
  total: number;
  /**
   * Los bloques de totales, en el orden del documento. Opcional porque un
   * `resultado` congelado antes de este campo no lo trae; ahí hay un solo
   * bloque, el de los totales sueltos.
   */
  bloques?: BloqueDeTotales[];
  /** El monto de cada moneda (ver `MontosPorMoneda`). Opcional por lo mismo que `bloques`. */
  montos?: MontosPorMoneda;
  avisos: string[];
}
