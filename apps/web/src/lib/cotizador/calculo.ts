/**
 * El motor de cálculo del cotizador.
 *
 * Puro: recibe lo capturado y devuelve números. No toca la base, no lee el
 * catálogo y no consulta el tipo de cambio — todo eso entra como dato.
 *
 * El orden de las operaciones es parte de la regla, no un detalle: cambiarlo
 * cambia los centavos, y los centavos son lo que el cliente ya tiene en un PDF
 * firmado.
 */
import type {
  BloqueDeTotales,
  Concepto,
  ConceptoCalculado,
  EntradaCotizacion,
  Esfuerzo,
  Gasto,
  GastoCalculado,
  Moneda,
  MontosPorMoneda,
  Partida,
  PartidaCalculada,
  ResultadoCotizacion,
} from "./tipos";

/** IVA vigente, en por ciento. Una constante con nombre, no un 16 suelto. */
export const IVA_PCT = 16;
/** El mismo IVA como factor, para multiplicar. */
export const IVA = IVA_PCT / 100;

/** Nodos que cubre el costo base de un estudio, cuando no se configura otro. */
export const BASE_NODOS_POR_OMISION = 10;

/**
 * El valor como decimal exacto: `digitos × 10^exp`, con su signo.
 *
 * Parte de `String(n)`, que es la representación decimal MÁS CORTA que vuelve
 * a dar exactamente ese número. Es lo que convierte el redondeo en una
 * operación determinista: el usuario escribió `2.675` y eso es lo que se
 * redondea, no el `2.67499999999999982236…` que el binario guarda por dentro.
 */
function aDecimal(n: number): { negativo: boolean; digitos: bigint; exp: number } {
  let s = String(Math.abs(n));
  let exp = 0;

  // Notación científica: `1e-7`, `1.5e+21`.
  const e = s.indexOf("e");
  if (e >= 0) {
    exp = parseInt(s.slice(e + 1), 10);
    s = s.slice(0, e);
  }
  const punto = s.indexOf(".");
  if (punto >= 0) {
    exp -= s.length - punto - 1;
    s = s.slice(0, punto) + s.slice(punto + 1);
  }
  return { negativo: n < 0, digitos: BigInt(s), exp };
}

const DIEZ = 10n;

function potencia(n: number): bigint {
  let r = 1n;
  for (let i = 0; i < n; i++) r *= DIEZ;
  return r;
}

/**
 * Redondeo a dos decimales, aplicado en CADA paso.
 *
 * No es cosmético: redondear solo al final da diferencias de centavos contra
 * lo que el cliente ya recibió, y una cotización que no cuadra con su PDF no
 * sirve para cobrar.
 *
 * ARITMÉTICA EXACTA, NO FLOTANTE
 * ------------------------------
 * Se pasa el valor a centavos enteros con `BigInt` y se redondea ahí. La
 * versión anterior hacía `Math.round((Math.abs(n) + Number.EPSILON) * 100)`, y
 * esa suma de un épsilon es un parche con dos agujeros: el épsilon es fijo
 * mientras el error del binario crece con la magnitud, así que acierta en
 * `2.675` y falla en `2666666.675`; y donde el binario ya estaba por encima
 * del medio centavo, empuja de más.
 *
 * Con enteros no hay nada que empujar. `BigInt` es parte del lenguaje —no
 * entra una dependencia— y aquí basta de sobra: una cotización cabe en catorce
 * dígitos y las operaciones son unas pocas por partida.
 *
 * El medio centavo **se aleja de cero** en los dos sentidos, que es la regla de
 * los importes: `2.675 → 2.68` y `-2.675 → -2.68`. `Math.round` de JavaScript
 * no sirve para esto porque manda el medio hacia +infinito.
 */
export function redondear(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n === 0) return 0;

  const { negativo, digitos, exp } = aDecimal(n);

  // El valor en centavos es `digitos × 10^(exp + 2)`.
  const k = exp + 2;
  let centavos: bigint;
  if (k >= 0) {
    // Ya es entero de centavos: no hay nada que redondear.
    centavos = digitos * potencia(k);
  } else {
    const divisor = potencia(-k);
    const q = digitos / divisor;
    const resto = digitos % divisor;
    // Medio o más sube. Como se trabaja con la magnitud, "subir" es alejarse
    // de cero.
    centavos = resto * 2n >= divisor ? q + 1n : q;
  }

  if (centavos === 0n) return 0;
  return Number(negativo ? -centavos : centavos) / 100;
}

/**
 * Horas y costo de un estudio por esfuerzo.
 *
 * `horas = horas/día × días/semana × ingenieros × semanas`
 *
 * Exige los cinco parámetros. Si falta alguno devuelve null y el concepto cae
 * a costo fijo: inventar un valor por omisión produciría un precio que nadie
 * puede explicar.
 */
export function costoPorEsfuerzo(e: Esfuerzo): { horas: number; costo: number } | null {
  const { horasPorDia, diasPorSemana, ingenieros, semanas, tarifaHora } = e;
  if (!horasPorDia || !diasPorSemana || !semanas || !tarifaHora) return null;
  const ings = ingenieros || 1;
  const horas = horasPorDia * diasPorSemana * ings * semanas;
  return { horas, costo: redondear(horas * tarifaHora) };
}

/**
 * El importe de un concepto: `costo × cantidad × (1 + utilidad%)`, convertido
 * a la moneda de la cotización si su costo viene en otra.
 */
function calcularConcepto(
  c: Concepto,
  monedaCotizacion: string,
  tipoCambio: number | null,
  baseNodosPorOmision: number,
  avisos: string[],
): ConceptoCalculado {
  const cantidad = Number(c.cantidad) || 0;
  const utilidad = 1 + (Number(c.utilidadPct) || 0) / 100;
  const etiqueta = c.codigo || c.descripcion || "(sin código)";

  // El tipo de cambio solo entra si el costo viene en otra moneda.
  const monedaCosto = c.monedaCosto ?? monedaCotizacion;
  let factorMoneda = 1;
  if (monedaCosto !== monedaCotizacion) {
    if (!tipoCambio) {
      avisos.push(
        `El concepto "${etiqueta}" tiene su costo en ${monedaCosto} y la cotización cierra en ` +
          `${monedaCotizacion}, pero no hay tipo de cambio. Se tomó como 0.`,
      );
      factorMoneda = 0;
    } else {
      factorMoneda = monedaCosto === "USD" ? tipoCambio : 1 / tipoCambio;
    }
  }

  const esf = c.esfuerzo ? costoPorEsfuerzo(c.esfuerzo) : null;

  if (esf) {
    const costoEstudio = redondear(esf.costo * utilidad * factorMoneda);
    // El mismo cálculo sin el factor de utilidad: es el costo limpio, y la
    // diferencia contra el de arriba es la utilidad del concepto.
    const netoEstudio = redondear(esf.costo * factorMoneda);
    const nodos = Number(c.esfuerzo?.nodos) || 0;
    if (nodos) {
      const base = Number(c.esfuerzo?.baseNodos) || baseNodosPorOmision;
      return {
        codigo: c.codigo,
        descripcion: c.descripcion,
        cantidad,
        unidad: c.unidad,
        costoUnitario: costoEstudio,
        importe: redondear((costoEstudio / base) * nodos),
        importeNeto: redondear((netoEstudio / base) * nodos),
        forma: "NODOS",
        horas: esf.horas,
      };
    }
    return {
      codigo: c.codigo,
      descripcion: c.descripcion,
      cantidad,
      unidad: c.unidad,
      costoUnitario: costoEstudio,
      importe: redondear(costoEstudio * (cantidad || 1)),
      importeNeto: redondear(netoEstudio * (cantidad || 1)),
      forma: "ESFUERZO",
      horas: esf.horas,
    };
  }

  if (c.esfuerzo) {
    avisos.push(
      `El estudio "${etiqueta}" no trae todos los parámetros de esfuerzo ` +
        "(horas/día, días/semana, semanas y tarifa); se cotizó con su costo fijo.",
    );
  }

  const costo = Number(c.costo) || 0;
  if (costo === 0) {
    avisos.push(`El concepto "${etiqueta}" tiene costo 0.`);
  }
  const unitario = redondear(costo * utilidad * factorMoneda);
  const unitarioNeto = redondear(costo * factorMoneda);
  return {
    codigo: c.codigo,
    descripcion: c.descripcion,
    cantidad,
    unidad: c.unidad,
    costoUnitario: unitario,
    importe: redondear(unitario * cantidad),
    importeNeto: redondear(unitarioNeto * cantidad),
    forma: "FIJO",
  };
}

/**
 * El importe de un gasto, en la moneda de los gastos.
 *
 * Si su costo viene en otra moneda se convierte aquí, con la misma regla que
 * los conceptos: sin tipo de cambio no se inventa uno, se toma como 0 y se
 * avisa.
 */
function calcularGasto(
  g: Gasto,
  monedaGastos: string,
  tipoCambio: number | null,
  avisos: string[],
): GastoCalculado {
  const cantidad = Number(g.cantidad) || 0;
  const costo = Number(g.costo) || 0;
  const utilidad = 1 + (Number(g.utilidadPct) || 0) / 100;
  const etiqueta = g.codigo || g.descripcion || "(sin código)";

  // Un gasto negativo no es un gasto. Un descuento al cliente se hace con el
  // ajuste de la partida, que es explícito y sale en el reporte; metido aquí
  // se repartiría entre partidas y nadie entendería de dónde salió.
  if (costo < 0 || cantidad < 0) {
    throw new Error(
      `El gasto "${etiqueta}" tiene un importe negativo. Un descuento se captura ` +
        "como ajuste negativo de la partida, no como gasto.",
    );
  }
  if (costo === 0) avisos.push(`El gasto "${etiqueta}" tiene costo 0.`);

  const monedaCosto = g.monedaCosto ?? monedaGastos;
  let factorMoneda = 1;
  if (monedaCosto !== monedaGastos) {
    if (!tipoCambio) {
      avisos.push(
        `El gasto "${etiqueta}" tiene su costo en ${monedaCosto} y los gastos se llevan en ` +
          `${monedaGastos}, pero no hay tipo de cambio. Se tomó como 0.`,
      );
      factorMoneda = 0;
    } else {
      factorMoneda = monedaCosto === "USD" ? tipoCambio : 1 / tipoCambio;
    }
  }

  return {
    codigo: g.codigo,
    descripcion: g.descripcion,
    cantidad,
    importe: redondear(costo * cantidad * utilidad * factorMoneda),
    destino: g.destino ?? "GENERAL",
  };
}

/**
 * Reparte un total entre partidas, con la última absorbiendo la diferencia del
 * redondeo.
 *
 * Sin eso, la suma de lo repartido no cuadra con el total y el documento
 * muestra dos números distintos para lo mismo.
 */
function repartir(total: number, pesos: number[]): number[] {
  if (pesos.length === 0) return [];
  const suma = pesos.reduce((s, p) => s + p, 0);
  const partes =
    suma > 0
      ? pesos.map((p) => redondear((total * p) / suma))
      : pesos.map(() => redondear(total / pesos.length));
  const repartido = partes.reduce((s, p) => s + p, 0);
  const sobra = redondear(total - repartido);
  if (sobra !== 0) partes[partes.length - 1] = redondear(partes[partes.length - 1] + sobra);
  return partes;
}

/**
 * Si a esta cotización le falta el tipo de cambio para poder mandarse a
 * revisión. Sin tipo capturado, falta en dos casos:
 *
 * - **Hay algo que convertir**, en cualquier modo (decisión del 29 dic): un
 *   concepto con su costo en otra moneda que la de su partida, un gasto en
 *   otra moneda que la de los gastos, o gastos que van a una partida de otra
 *   moneda. El motor no inventa el tipo: toma esos importes como 0 o los deja
 *   fuera, y con eso el precio saldría corto sin que nadie lo decidiera.
 * - **En `POR_PARTIDA`, alguna partida en USD**, aunque no haya nada que
 *   convertir (regla del 26 nov): el tipo de cambio de la versión es parte de
 *   lo que se revisa y se congela.
 *
 * La usan el aviso del motor y, en el servidor, «Mandar a revisión».
 */
export function faltaTipoCambio(entrada: EntradaCotizacion): boolean {
  const tc = entrada.tipoCambio?.valor;
  if (tc && tc > 0) return false;
  const porPartida = entrada.modo === "POR_PARTIDA";
  const monedaDe = (p: Partida): Moneda => (porPartida && p.moneda) || entrada.moneda;
  const monedaGastos = entrada.monedaGastos ?? entrada.moneda;
  const { partidas } = entrada;
  const gastos = entrada.gastos ?? [];

  if (porPartida && partidas.some((p) => monedaDe(p) === "USD")) return true;
  if (partidas.some((p) => p.conceptos.some((c) => c.monedaCosto && c.monedaCosto !== monedaDe(p)))) return true;
  if (gastos.some((g) => g.monedaCosto && g.monedaCosto !== monedaGastos)) return true;

  // A dónde va cada gasto, con las mismas reglas que el reparto: el dirigido a
  // una partida que existe va a ella; los demás, a las que reciben generales.
  const porId = new Map(partidas.map((p) => [p.id, p]));
  const generales = partidas.filter((p) => p.recibeGastosGenerales !== false);
  return gastos.some((g) => {
    const dirigida = g.destino && g.destino !== "GENERAL" ? porId.get(g.destino.partida) : undefined;
    return (dirigida ? [dirigida] : generales).some((p) => monedaDe(p) !== monedaGastos);
  });
}

/**
 * El monto de cada moneda a partir de los bloques: el total del bloque mayor
 * de esa moneda.
 *
 * Una sola regla sirve para los tres casos porque los bloques ya vienen
 * agrupados como toca: en `GENERAL` hay uno; en `POR_PARTIDA` sin marca hay
 * uno por moneda, así que «el mayor» es el único; y con la marca de
 * alternativas hay uno por partida, así que es la partida mayor —la que más
 * podría entrar—, no la suma de opciones que se excluyen entre sí.
 */
export function montosDeBloques(
  bloques: BloqueDeTotales[],
  opciones: { alternativas?: boolean; tipoCambio?: number | null } = {},
): MontosPorMoneda {
  const montos: MontosPorMoneda = { MXN: null, USD: null };
  // Con alternativas el cliente toma UNA: cuenta solo la mayor, aunque estén
  // en monedas distintas. Sin tipo de cambio no hay cómo compararlas; queda la
  // mayor de cada moneda y «Mandar a revisión» lo rechaza (`faltaTipoCambio`).
  if (opciones.alternativas) {
    const mayor = alternativaMayor(bloques, opciones.tipoCambio ?? null);
    if (mayor) {
      montos[mayor.moneda] = mayor.total;
      return montos;
    }
  }
  for (const b of bloques) {
    const actual = montos[b.moneda];
    if (actual === null || b.total > actual) montos[b.moneda] = b.total;
  }
  return montos;
}

/**
 * La alternativa que cuenta: la de total mayor (con empate, la primera).
 *
 * Si están en monedas distintas se comparan con el tipo de cambio de la
 * cotización, en pesos (decisión del 29 dic). Sin tipo de cambio devuelve
 * `null`: comparar dólares con pesos tal cual elegiría al azar.
 */
export function alternativaMayor(
  bloques: BloqueDeTotales[],
  tipoCambio: number | null,
): BloqueDeTotales | null {
  const mezcla = new Set(bloques.map((b) => b.moneda)).size > 1;
  if (mezcla && !(tipoCambio && tipoCambio > 0)) return null;
  const enPesos = (b: BloqueDeTotales) => (mezcla && b.moneda === "USD" ? b.total * tipoCambio! : b.total);
  let mayor: BloqueDeTotales | null = null;
  for (const b of bloques) {
    if (!mayor || enPesos(b) > enPesos(mayor)) mayor = b;
  }
  return mayor;
}

/** Lo que avisa el motor cuando `faltaTipoCambio`. */
export const AVISO_FALTA_TIPO_CAMBIO =
  "Falta el tipo de cambio: sin él no se manda a revisión una cotización con partidas en USD " +
  "(en «Totales por partida») ni con importes que convertir entre MXN y USD.";

export function calcularCotizacion(entrada: EntradaCotizacion): ResultadoCotizacion {
  const avisos: string[] = [];
  const moneda = entrada.moneda;
  const monedaGastos = entrada.monedaGastos ?? moneda;
  const tipoCambio = entrada.tipoCambio?.valor && entrada.tipoCambio.valor > 0
    ? entrada.tipoCambio.valor
    : null;
  const reparto = entrada.reparto ?? "IGUAL";
  const asesoriaPct = Number(entrada.asesoriaPct) || 0;
  const baseNodos = entrada.baseNodosPorOmision || BASE_NODOS_POR_OMISION;

  // En `GENERAL` la moneda y la asesoría de cada partida se ignoran: todas
  // cierran en la de la cotización, con el porcentaje global. Así una
  // cotización que vuelve de «Totales por partida» calcula igual que si nunca
  // hubiera salido.
  const porPartida = entrada.modo === "POR_PARTIDA";
  const alternativas = porPartida && entrada.alternativas === true;
  const monedaDe = (p: Partida): Moneda => (porPartida && p.moneda) || moneda;
  // `null` y `undefined` heredan; un 0 escrito es 0.
  const asesoriaDe = (p: Partida): number =>
    porPartida && p.asesoriaPct !== undefined && p.asesoriaPct !== null
      ? Number(p.asesoriaPct) || 0
      : asesoriaPct;

  if (entrada.tipoCambio?.origen === "PREFERENTE" && !entrada.tipoCambio.motivo?.trim()) {
    avisos.push("El tipo de cambio preferente no trae motivo. Sin él nadie puede revisarlo.");
  }
  // El id es la llave con la que un gasto apunta a su partida y con la que se
  // religa el armado al releerlo. Duplicado, el gasto iría a parar a cualquiera
  // de las dos y el resultado dependería del orden del arreglo.
  const vistos = new Set<string>();
  for (const p of entrada.partidas) {
    if (vistos.has(p.id)) {
      throw new Error(`Hay dos partidas con el id "${p.id}". El id tiene que ser único.`);
    }
    vistos.add(p.id);
  }

  // ── 6. Avisos sobre lo capturado ──────────────────────────────────────────
  if (asesoriaPct > 100 || asesoriaPct < 0) {
    avisos.push(
      `La asesoría es ${asesoriaPct} %, fuera del rango razonable de 0 a 100. Revísala.`,
    );
  }

  // ── 1. Los conceptos de cada partida ────────────────────────────────────────
  // Cada concepto se convierte a la moneda DE SU PARTIDA: en la 078, los
  // servicios cotizados en dólares entran en partidas que cierran en pesos.
  const partidas = entrada.partidas.map((p: Partida, i): PartidaCalculada => {
    const monedaPartida = monedaDe(p);
    const pctPartida = asesoriaDe(p);
    if (porPartida && p.asesoriaPct !== undefined && p.asesoriaPct !== null && (pctPartida > 100 || pctPartida < 0)) {
      avisos.push(
        `La asesoría de la partida ${p.orden ?? i + 1} es ${pctPartida} %, fuera del rango razonable de ` +
          "0 a 100. Revísala.",
      );
    }
    const conceptos = p.conceptos.map((c) =>
      calcularConcepto(c, monedaPartida, tipoCambio, baseNodos, avisos),
    );
    const costoConceptos = redondear(conceptos.reduce((s, c) => s + c.importe, 0));
    const netoConceptos = redondear(
      conceptos.reduce((s, c) => s + (c.importeNeto ?? c.importe), 0),
    );
    if (conceptos.length === 0) {
      avisos.push(`La partida ${p.orden ?? i + 1} no tiene conceptos.`);
    }
    if (!p.titulo?.trim()) {
      avisos.push(`La partida ${p.orden ?? i + 1} no tiene título. Es lo que lee el cliente.`);
    }
    return {
      id: p.id,
      orden: p.orden ?? i + 1,
      titulo: p.titulo,
      cantidad: Number(p.cantidad) || 0,
      unidad: p.unidad,
      moneda: monedaPartida,
      asesoriaPct: pctPartida,
      conceptos,
      costoConceptos,
      utilidadConceptos: redondear(costoConceptos - netoConceptos),
      gastoAsignado: 0,
      costoTotal: 0,
      costoNeto: 0,
      asesoria: 0,
      ajuste: redondear(Number(p.ajuste) || 0),
      ajusteDerivado: false,
      total: 0,
      precioUnitario: 0,
      importe: 0,
    };
  });
  const porId = new Map(partidas.map((p) => [p.id, p]));

  // ── 2. Los gastos, en SU moneda ─────────────────────────────────────────────
  const gastos = (entrada.gastos ?? []).map((g) =>
    calcularGasto(g, monedaGastos, tipoCambio, avisos),
  );
  const totalGastos = redondear(gastos.reduce((s, g) => s + g.importe, 0));

  // Los que van a una partida concreta no se reparten: se cargan enteros.
  const asignadoDirecto = new Map<string, number>();
  let poolGeneral = 0;
  for (const g of gastos) {
    if (g.destino === "GENERAL") {
      poolGeneral = redondear(poolGeneral + g.importe);
      continue;
    }
    const destino = g.destino.partida;
    if (!porId.has(destino)) {
      avisos.push(
        `El gasto "${g.codigo ?? g.descripcion ?? ""}" apunta a la partida "${destino}", ` +
          "que no existe. Se repartió entre las generales.",
      );
      poolGeneral = redondear(poolGeneral + g.importe);
      continue;
    }
    asignadoDirecto.set(destino, redondear((asignadoDirecto.get(destino) ?? 0) + g.importe));
  }

  // ── 3. El reparto de los generales, ANTES de convertir ─────────────────────
  const quierenRecibir = partidas.filter(
    (p) => entrada.partidas.find((e) => e.id === p.id)?.recibeGastosGenerales !== false,
  );
  if (poolGeneral > 0 && quierenRecibir.length === 0) {
    avisos.push("Hay gastos generales y ninguna partida los recibe. Quedaron sin repartir.");
  }

  // En `POR_PARTIDA`, sin tipo de cambio una partida de otra moneda no puede
  // recibir gastos: convertírselos daría 0 y ese dinero se perdería. Sale del
  // reparto y las demás se lo llevan, como en el ERP viejo (`COT_03:646-662`).
  // Con reparto MANUAL no hay quién se lo lleve: lo capturado para ella se
  // pierde. En los dos casos ese precio no se congela, porque quedan gastos
  // por convertir y sin tipo de cambio no se manda a revisión
  // (`faltaTipoCambio`).
  const sinConversion = (p: PartidaCalculada): boolean =>
    porPartida && p.moneda !== monedaGastos && !tipoCambio;
  const reciben = quierenRecibir.filter((p) => !sinConversion(p));
  const fuera = quierenRecibir.filter(sinConversion);
  if (poolGeneral > 0 && fuera.length > 0) {
    // Con reparto MANUAL solo se pierde algo si a esas partidas se les había
    // capturado un monto: decirlo sin que lo haya sería falso.
    const manualPerdido = fuera.some(
      (p) => (Number(entrada.partidas.find((e) => e.id === p.id)?.gastoManual) || 0) > 0,
    );
    const destino =
      reciben.length === 0
        ? "Quedaron sin repartir."
        : reparto !== "MANUAL"
          ? `Se repartieron entre las de ${monedaGastos}.`
          : manualPerdido
            ? `Lo que se ${fuera.length === 1 ? "le" : "les"} repartió a mano quedó fuera.`
            : null;
    avisos.push(
      [
        `Los gastos están en ${monedaGastos} y no hay tipo de cambio:`,
        `${fuera.length === 1 ? "la partida" : "las partidas"} ${fuera.map((p) => p.orden).join(", ")}`,
        `no ${fuera.length === 1 ? "recibe" : "reciben"} gastos generales.`,
        destino,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  /**
   * El peso de una partida en el reparto proporcional, medido EN LA MONEDA DE
   * LOS GASTOS (el `pesoGasto` del ERP viejo, `COT_03:664-671`). Comparar
   * dólares con pesos tal cual haría que una partida de 1,000 USD pesara menos
   * que una de 5,000 MXN. No se redondea: solo es un peso.
   */
  const peso = (p: PartidaCalculada): number => {
    if (!porPartida || p.moneda === monedaGastos) return p.costoConceptos;
    // Las que no tienen tipo de cambio ya salieron del reparto.
    if (!tipoCambio) return 0;
    return monedaGastos === "MXN" ? p.costoConceptos * tipoCambio : p.costoConceptos / tipoCambio;
  };

  const repartoGeneral = new Map<string, number>();
  if (poolGeneral > 0 && reciben.length > 0) {
    let partes: number[];
    if (reparto === "PROPORCIONAL") {
      partes = repartir(poolGeneral, reciben.map(peso));
    } else if (reparto === "MANUAL") {
      partes = reciben.map((p) =>
        redondear(Number(entrada.partidas.find((e) => e.id === p.id)?.gastoManual) || 0),
      );
      const asignado = redondear(partes.reduce((s, x) => s + x, 0));
      if (asignado !== poolGeneral) {
        avisos.push(
          `Los gastos repartidos a mano suman ${asignado.toFixed(2)} y el total es ` +
            `${poolGeneral.toFixed(2)}. Faltan ${redondear(poolGeneral - asignado).toFixed(2)}.`,
        );
      }
    } else {
      partes = repartir(poolGeneral, reciben.map(() => 1));
    }
    reciben.forEach((p, i) => repartoGeneral.set(p.id, partes[i]));
  }

  // ── 4. Y ahora sí, la conversión, a la moneda de cada partida ──────────────
  const convertir = (monto: number, destino: Moneda): number => {
    if (monedaGastos === destino || monto === 0) return monto;
    if (!tipoCambio) return 0;
    return redondear(monedaGastos === "USD" ? monto * tipoCambio : monto / tipoCambio);
  };
  if (!porPartida && monedaGastos !== moneda && !tipoCambio && (poolGeneral > 0 || asignadoDirecto.size > 0)) {
    avisos.push(
      `Los gastos están en ${monedaGastos} y la cotización cierra en ${moneda}. ` +
        "Sin tipo de cambio no se pueden repartir: quedaron fuera.",
    );
  }

  for (const p of partidas) {
    const destino = p.moneda ?? moneda;
    const general = repartoGeneral.get(p.id) ?? 0;
    const directo = asignadoDirecto.get(p.id) ?? 0;
    // Un gasto dirigido no tiene a quién más ir: sin tipo de cambio se pierde,
    // y hay que decirlo.
    if (porPartida && directo > 0 && destino !== monedaGastos && !tipoCambio) {
      avisos.push(
        `Los gastos dirigidos a la partida ${p.orden} están en ${monedaGastos} y ella cierra en ` +
          `${destino}. Sin tipo de cambio no se pueden convertir: quedaron fuera.`,
      );
    }
    p.gastoAsignado = redondear(convertir(general, destino) + convertir(directo, destino));
    p.costoTotal = redondear(p.costoConceptos + p.gastoAsignado);
    // El costo limpio: los conceptos sin su utilidad, más los mismos gastos.
    // Los gastos ya traen la suya aplicada en `calcularGasto` y aquí no se
    // separa: el panel mide la utilidad de los conceptos, que es la que el
    // cotizador captura partida por partida.
    p.costoNeto = redondear(p.costoTotal - (p.utilidadConceptos ?? 0));
  }

  // ── 5. La asesoría: UN porcentaje, repartido en proporción al costo ────────
  // Siempre proporcional, sin importar cómo se repartieron los gastos. Es lo
  // que reproduce la práctica manual de poner el mismo % a cada partida: un
  // porcentaje plano sobre cada base es idéntico a repartir el total en
  // proporción a esas bases.
  //
  // En `POR_PARTIDA` no hay nada que repartir: cada partida lleva su
  // porcentaje sobre su propio costo (`COT_03:778-783`). Aquí el ERP viejo y
  // este motor dan lo mismo; la diferencia IGUAL contra proporcional solo
  // existe en `GENERAL`.
  if (porPartida) {
    for (const p of partidas) {
      const pct = p.asesoriaPct ?? 0;
      if (pct > 0 && p.costoTotal > 0) p.asesoria = redondear(p.costoTotal * (pct / 100));
    }
  } else {
    const baseAsesoria = redondear(partidas.reduce((s, p) => s + p.costoTotal, 0));
    if (asesoriaPct > 0 && baseAsesoria > 0) {
      const total = redondear(baseAsesoria * (asesoriaPct / 100));
      partidas.forEach((p) => {
        p.asesoria = redondear((total * p.costoTotal) / baseAsesoria);
      });
    }
  }

  // ── 6. El total de cada partida y lo que ve el cliente ─────────────────────
  const porIdEntrada = new Map(entrada.partidas.map((p) => [p.id, p]));
  for (const p of partidas) {
    const calculado = redondear(p.costoTotal + p.asesoria);
    const precioFinal = porIdEntrada.get(p.id)?.precioUnitarioFinal;

    // Con precio final, el ajuste se DERIVA en vez de capturarse: la
    // diferencia contra el cálculo queda a la vista en lugar de aparecer un
    // precio que nadie sabe de dónde sale.
    if (precioFinal !== undefined && precioFinal !== null && p.cantidad > 0) {
      const objetivo = redondear(Number(precioFinal) * p.cantidad);
      p.ajuste = redondear(objetivo - calculado);
      p.ajusteDerivado = true;

      // Vender por debajo del costo puede ser una decisión —entrar con un
      // cliente, cerrar un paquete— pero tiene que ser una decisión y no un
      // descuido.
      if (objetivo < p.costoTotal) {
        avisos.push(
          `La partida ${p.orden} se vendería en ${objetivo.toFixed(2)} y cuesta ` +
            `${p.costoTotal.toFixed(2)}: es una venta con pérdida de ` +
            `${redondear(p.costoTotal - objetivo).toFixed(2)}.`,
        );
      }
    }

    p.total = redondear(calculado + p.ajuste);
    p.precioUnitario = p.cantidad > 0 ? redondear(p.total / p.cantidad) : 0;
    // El importe se recompone desde el unitario redondeado: el cliente multiplica
    // lo que ve, y el subtotal tiene que dar lo mismo que él saca con su
    // calculadora.
    p.importe = redondear(p.precioUnitario * p.cantidad);
  }

  for (const p of partidas) {
    if (p.total < 0) {
      avisos.push(
        `La partida ${p.orden} cierra en ${p.total.toFixed(2)}, en negativo. ` +
          "Revisa su ajuste: una partida que resta no se le puede cobrar a nadie.",
      );
    }
  }

  // ── 7. Los bloques de totales ──────────────────────────────────────────────
  // Lo que en el documento cierra con su propio subtotal, IVA, total y letra.
  // En `GENERAL`, uno. En `POR_PARTIDA`, uno por moneda en el orden en que
  // aparecen —la 078: dólares y pesos—, y con la marca de alternativas uno por
  // partida —la 280—. MXN y USD nunca caen en el mismo.
  const grupos: { moneda: Moneda; partidas: PartidaCalculada[] }[] = [];
  if (!porPartida) {
    grupos.push({ moneda, partidas });
  } else if (alternativas) {
    for (const p of partidas) grupos.push({ moneda: p.moneda ?? moneda, partidas: [p] });
  } else {
    for (const p of partidas) {
      const m = p.moneda ?? moneda;
      const grupo = grupos.find((g) => g.moneda === m);
      if (grupo) grupo.partidas.push(p);
      else grupos.push({ moneda: m, partidas: [p] });
    }
  }
  const subtotalDe = (ps: PartidaCalculada[]) => redondear(ps.reduce((s, p) => s + p.importe, 0));

  if (!porPartida) {
    const subtotal = subtotalDe(partidas);
    if (subtotal < 0) {
      avisos.push(
        `El subtotal cierra en ${subtotal.toFixed(2)}, en negativo. La cotización no es cobrable así.`,
      );
    }
  } else if (!alternativas) {
    // Con alternativas cada bloque es una partida, y esa ya avisa arriba.
    for (const g of grupos) {
      const subtotal = subtotalDe(g.partidas);
      if (subtotal < 0) {
        avisos.push(
          `El subtotal en ${g.moneda} cierra en ${subtotal.toFixed(2)}, en negativo. ` +
            "Así no es cobrable.",
        );
      }
    }
  }
  // El IVA es el de la versión: una cotización vieja se reimprime con el que
  // llevaba. Sin captura, el vigente.
  const ivaPct = entrada.ivaPct === undefined || entrada.ivaPct === null
    ? IVA_PCT
    : Number(entrada.ivaPct);

  // Igual que la asesoría: fuera de 0–100 no es una tasa rara, es un error de
  // captura. Un IVA negativo deja el total por debajo del subtotal, que es de
  // las cosas que nadie mira dos veces porque "el sistema lo calculó".
  if (!Number.isFinite(ivaPct) || ivaPct < 0 || ivaPct > 100) {
    avisos.push(`El IVA es ${entrada.ivaPct} %, fuera del rango razonable de 0 a 100. Revísalo.`);
  }

  // El IVA de cada bloque va sobre SU subtotal: es el que se imprime debajo de
  // él. El de la 078 en dólares es 243,229.40 × 16 % = 38,916.70, no la suma
  // de los IVA de sus dos partidas.
  const bloques: BloqueDeTotales[] = grupos.map((g) => {
    const subtotal = subtotalDe(g.partidas);
    const iva = redondear(subtotal * (ivaPct / 100));
    return {
      moneda: g.moneda,
      partidas: g.partidas.map((p) => p.id),
      subtotal,
      iva,
      total: redondear(subtotal + iva),
    };
  });
  const montos = montosDeBloques(bloques, { alternativas, tipoCambio });

  // ── 8. Los totales sueltos: el bloque que cuenta en la moneda de la cotización
  // Ver `ResultadoCotizacion.moneda`. En `GENERAL` es el único bloque, con
  // todas las partidas: lo mismo que siempre.
  // Con alternativas, la moneda que cuenta es la de la alternativa mayor aunque
  // no sea la de la cotización: los totales sueltos dicen lo mismo que
  // `montos`. Dentro de esa moneda, la mayor es esa misma alternativa.
  const mayor = alternativas ? alternativaMayor(bloques, tipoCambio) : null;
  const monedaPrincipal =
    mayor?.moneda ?? (bloques.some((b) => b.moneda === moneda) ? moneda : bloques[0]?.moneda ?? moneda);
  let principal: BloqueDeTotales | undefined;
  for (const b of bloques) {
    if (b.moneda === monedaPrincipal && (!principal || b.total > principal.total)) principal = b;
  }
  const enPrincipal = new Set(principal?.partidas ?? []);
  const delPrincipal = partidas.filter((p) => enPrincipal.has(p.id));

  if (faltaTipoCambio(entrada)) {
    avisos.push(AVISO_FALTA_TIPO_CAMBIO);
  }

  return {
    modo: porPartida ? "POR_PARTIDA" : "GENERAL",
    alternativas,
    moneda: monedaPrincipal,
    ivaPct,
    partidas,
    gastos,
    costoTotal: redondear(delPrincipal.reduce((s, p) => s + p.costoTotal, 0)),
    costoNeto: redondear(delPrincipal.reduce((s, p) => s + (p.costoNeto ?? p.costoTotal), 0)),
    utilidadConceptos: redondear(delPrincipal.reduce((s, p) => s + (p.utilidadConceptos ?? 0), 0)),
    totalGastos,
    asesoriaPct,
    asesoria: redondear(delPrincipal.reduce((s, p) => s + p.asesoria, 0)),
    subtotal: principal?.subtotal ?? 0,
    iva: principal?.iva ?? 0,
    total: principal?.total ?? 0,
    bloques,
    montos,
    avisos,
  };
}
