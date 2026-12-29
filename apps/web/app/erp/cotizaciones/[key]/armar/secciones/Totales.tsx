"use client";

import { alternativaQueCuenta, importeEnLetra, type Armado, type ResultadoCotizacion } from "@/src/lib/cotizador";
import { conMoneda, etiqueta, pesos, tarjeta } from "../ui";

/**
 * Los totales, en dos bloques que no se mezclan.
 *
 * Arriba, **el panel interno**: costo, precio y margen por partida. Se llama
 * "costo total" y nunca "subtotal" — el subtotal es lo que ve el cliente, y
 * usar la misma palabra para las dos cosas es cómo alguien acaba leyendo en
 * voz alta el número equivocado en una junta.
 *
 * Abajo, lo que ve el cliente: subtotal, IVA, total y la letra.
 */
export function Totales({ armado, resultado }: { armado: Armado; resultado: ResultadoCotizacion }) {
  const margen = (precio: number, costo: number) => (precio > 0 ? ((precio - costo) / precio) * 100 : 0);

  /**
   * El costo neto puede no venir: es opcional en el tipo porque un `resultado`
   * congelado antes de que existiera el campo no lo trae.
   *
   * Cuando falta se pinta `—` y **no se calcula margen**: recalcularlo hoy
   * sobre los parámetros de entonces daría un número que se ve igual de
   * confiable que uno real y no lo es.
   *
   * Hoy esto no se alcanza — el panel siempre recibe un resultado recién
   * calculado, nunca el congelado— y por eso aquí no hay un mensaje que lo
   * explique: sería texto que nadie puede ver ni probar. El mensaje entra con
   * el PR que haga que el panel lea lo congelado (plan, PR 7).
   */
  const costoDe = (p: ResultadoCotizacion["partidas"][number]) => p.costoNeto;

  // «Totales por partida»: un bloque por moneda, o uno por alternativa. Pesos
  // y dólares nunca caen en el mismo total.
  const porPartida = resultado.modo === "POR_PARTIDA";
  const bloques = porPartida && resultado.bloques?.length ? resultado.bloques : null;
  const tituloDe = (id: string) => {
    const i = resultado.partidas.findIndex((p) => p.id === id);
    return resultado.partidas[i]?.titulo || `Partida ${i + 1}`;
  };
  // Con alternativas cuenta una sola. Sin tipo de cambio y en monedas
  // distintas no se puede elegir, y no se marca ninguna.
  const cuenta = alternativaQueCuenta(resultado, armado.tipoCambio?.valor);
  // Los renglones de suma son del bloque principal. En «Un solo total» es todo;
  // en «Totales por partida» solo valen si son la alternativa que cuenta. Sin
  // alternativas, cada moneda ya tiene su total a la derecha.
  const conSuma = !porPartida || cuenta !== null;
  const importe = (n: number, p: ResultadoCotizacion["partidas"][number]) =>
    porPartida ? conMoneda(n, p.moneda ?? resultado.moneda) : pesos(n);
  const suma = (n: number) => (porPartida ? conMoneda(n, resultado.moneda) : pesos(n));

  return (
    <section className="grid gap-4 lg:grid-cols-2">
      {/* ── Interno ─────────────────────────────────────────────────────────── */}
      <div className={`${tarjeta} p-4`}>
        <div className="flex items-baseline justify-between">
          <h2 className="font-head text-xl text-white uppercase tracking-wide">Costo total</h2>
          <span className="font-mono text-[9px] text-amber uppercase tracking-widest">solo interno</span>
        </div>
        <p className="font-body text-xs text-white/40 mt-1">
          No sale en el documento. El costo es lo que cuesta hacer el trabajo —conceptos y gastos,{" "}
          <strong className="text-white/60">sin la utilidad</strong>— contra lo que se va a cobrar.
        </p>

        <table className="w-full mt-3 text-sm">
          <thead>
            <tr className="text-left">
              <th className={`${etiqueta} font-normal pb-1`}>Partida</th>
              <th className={`${etiqueta} font-normal pb-1 text-right`}>Costo</th>
              <th className={`${etiqueta} font-normal pb-1 text-right`}>Precio</th>
              <th className={`${etiqueta} font-normal pb-1 text-right`}>Margen</th>
            </tr>
          </thead>
          <tbody className="font-mono text-xs">
            {resultado.partidas.map((p, i) => {
              const costo = costoDe(p);
              return (
                <tr key={p.id} className="border-t border-white/5">
                  <td className="py-1.5 font-body text-white/70">{p.titulo || `Partida ${i + 1}`}</td>
                  <td className="py-1.5 text-right text-white/50">
                    {costo === undefined ? "—" : importe(costo, p)}
                  </td>
                  <td className="py-1.5 text-right text-white">{importe(p.importe, p)}</td>
                  <td
                    className={`py-1.5 text-right ${
                      costo !== undefined && margen(p.importe, costo) < 0 ? "text-danger" : "text-white/70"
                    }`}
                  >
                    {costo === undefined ? "—" : `${margen(p.importe, costo).toFixed(1)} %`}
                  </td>
                </tr>
              );
            })}
            {conSuma && (
              <tr className="border-t border-white/20 font-bold">
                <td className="py-2 font-body text-white">
                  {cuenta ? `Cuenta: ${tituloDe(cuenta.partidas[0])}` : "Total"}
                </td>
                <td className="py-2 text-right text-white/60">
                  {resultado.costoNeto === undefined ? "—" : suma(resultado.costoNeto)}
                </td>
                <td className="py-2 text-right text-white">{suma(resultado.subtotal)}</td>
                <td
                  className={`py-2 text-right ${
                    resultado.costoNeto !== undefined && margen(resultado.subtotal, resultado.costoNeto) < 0
                      ? "text-danger"
                      : "text-green"
                  }`}
                >
                  {resultado.costoNeto === undefined
                    ? "—"
                    : `${margen(resultado.subtotal, resultado.costoNeto).toFixed(1)} %`}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {/* La utilidad, en su propio renglón: es la diferencia entre el costo
            de arriba y el "costo directo" con el que se construye el precio,
            y sin verla nadie entiende por qué no son el mismo número. */}
        {conSuma && resultado.utilidadConceptos !== undefined && (
          <dl className="mt-3 border-t border-white/10 pt-3 space-y-1 font-mono text-xs">
            <div className="flex justify-between">
              <dt className="font-body text-white/50">Utilidad en los conceptos</dt>
              <dd className="text-white/70">{suma(resultado.utilidadConceptos)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="font-body text-white/40">Costo directo (costo + utilidad)</dt>
              <dd className="text-white/50">{suma(resultado.costoTotal)}</dd>
            </div>
          </dl>
        )}
      </div>

      {/* ── Lo que ve el cliente ────────────────────────────────────────────── */}
      <div className={`${tarjeta} p-4`}>
        <h2 className="font-head text-xl text-white uppercase tracking-wide">Lo que ve el cliente</h2>
        <p className="font-body text-xs text-white/40 mt-1">
          El total es la suma de los importes de las partidas: si el cliente multiplica cada unitario por
          su cantidad y suma, le tiene que dar esto.
        </p>

        {bloques ? (
          <div className="mt-4 space-y-4">
            {bloques.map((b, i) => (
              <div key={i} className="border-t border-white/10 pt-3 first:border-t-0 first:pt-0">
                <div className="flex items-center gap-2">
                  <p className={etiqueta}>
                    {resultado.alternativas ? `Alternativa: ${tituloDe(b.partidas[0])}` : `En ${b.moneda}`}
                  </p>
                  {cuenta === b && (
                    <span className="font-mono text-[9px] px-2 py-0.5 rounded-full bg-green/15 text-green">
                      CUENTA EN EL MONTO
                    </span>
                  )}
                </div>
                <dl className="mt-2 space-y-1 font-mono text-sm">
                  <div className="flex justify-between">
                    <dt className="text-white/50">Subtotal</dt>
                    <dd className="text-white">{conMoneda(b.subtotal, b.moneda)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-white/50">IVA {armado.ivaPct} %</dt>
                    <dd className="text-white">{conMoneda(b.iva, b.moneda)}</dd>
                  </div>
                  <div className="flex justify-between border-t border-white/20 pt-1">
                    <dt className="text-white font-bold">Total</dt>
                    <dd className="text-white font-bold">{conMoneda(b.total, b.moneda)}</dd>
                  </div>
                </dl>
                <p className="font-body text-xs text-white/60 mt-2">{importeEnLetra(b.total, b.moneda)}</p>
              </div>
            ))}
          </div>
        ) : (
          <>
        <dl className="mt-4 space-y-2 font-mono text-sm">
          <div className="flex justify-between">
            <dt className="text-white/50">Subtotal</dt>
            <dd className="text-white">{conMoneda(resultado.subtotal, resultado.moneda)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-white/50">IVA {armado.ivaPct} %</dt>
            <dd className="text-white">{conMoneda(resultado.iva, resultado.moneda)}</dd>
          </div>
          <div className="flex justify-between border-t border-white/20 pt-2">
            <dt className="text-white font-bold">Total</dt>
            <dd className="text-white font-bold">{conMoneda(resultado.total, resultado.moneda)}</dd>
          </div>
        </dl>

        {/* La letra va aquí y no suelta al final de la pantalla: es parte de
            lo que ve el cliente, justo debajo del total que describe. */}
        <p className="font-body text-xs text-white/60 mt-3 border-t border-white/10 pt-3">
          {importeEnLetra(resultado.total, resultado.moneda)}
        </p>
          </>
        )}

        {/* Los avisos del motor, donde se producen. */}
        {resultado.avisos.length > 0 && (
          <ul className="mt-4 space-y-1">
            {resultado.avisos.map((a, i) => (
              <li key={i} className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2">
                {a}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
