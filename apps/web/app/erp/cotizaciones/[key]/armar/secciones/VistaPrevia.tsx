"use client";

import {
  cantidadParaDocumento,
  avisoDeVistaPrevia,
  importeEnLetra,
  normasElegidas,
  unidadParaDocumento,
  type Armado,
  type ResultadoCotizacion,
} from "@/src/lib/cotizador";
import { FALTA_DATO, type Faltante } from "@/src/lib/cotizador/docs/valores";
import { LARGO_MAXIMO_NOTA } from "@/src/lib/nota-revision";
import { btnGhost, btnPrimary, conMoneda, etiqueta, input, pesos } from "../ui";

/**
 * Lo que va a ver el cliente, antes de que nadie lo mande a ningún lado.
 *
 * Mandar a revisión congela los importes: el revisor mira estos números y ya no
 * se mueven. Que el último paso sea leer lo que se va a mandar —y no un botón
 * que dispara— es la diferencia entre revisar y enterarse después.
 *
 * **Esto es un resumen, no el documento.** El PR del PDF lo sustituye por el
 * documento real con marca de BORRADOR; mientras tanto, enseña las mismas
 * cifras y las mismas condiciones que va a llevar.
 */
export function VistaPrevia({
  armado,
  resultado,
  cliente,
  titulo,
  folio,
  sinArmado,
  faltantes,
  bloqueo,
  nota,
  onNota,
  enviando,
  error,
  onCerrar,
  onMandar,
}: {
  armado: Armado;
  resultado: ResultadoCotizacion;
  cliente: string;
  titulo: string;
  folio: string;
  /** Las importadas de 2026 no pasaron por el cotizador y no tienen partidas. */
  sinArmado: boolean;
  /** Lo que saldría como `⟨falta⟩` en el documento. Con algo aquí, no se manda. */
  faltantes: Faltante[];
  /** Por qué no se puede mandar todavía (`motivoParaNoMandarARevision`), o `null`. */
  bloqueo: string | null;
  /** El recado para quien revisa. Va al correo, nunca al documento. */
  nota: string;
  onNota: (valor: string) => void;
  enviando: boolean;
  error: string | null;
  onCerrar: () => void;
  onMandar: () => void;
}) {
  const d = armado.documento;
  const normas = normasElegidas(d.normas, titulo);

  return (
    <div className="fixed inset-0 z-50 bg-navy/90 backdrop-blur-sm overflow-y-auto">
      <div className="max-w-3xl mx-auto my-6 bg-navy border border-white/20 rounded-xl">
        {/* Barra */}
        <div className="sticky top-0 bg-navy/95 backdrop-blur border-b border-white/10 px-5 py-3 flex items-center gap-3">
          <div className="flex-1">
            <p className={etiqueta}>Vista previa</p>
            <p className="font-mono text-sm text-white">{folio}</p>
          </div>
          <button className={btnGhost} onClick={onCerrar}>
            Seguir editando
          </button>
        </div>

        <div className="p-5 space-y-5">
          <p className="font-body text-xs text-white/40">
            Así van las cifras y las condiciones. El documento con su formato llega en cuanto
            esté el generador del PDF; lo que ves aquí es lo que va a decir.
          </p>

          <div>
            <p className={etiqueta}>Cliente</p>
            <p className="font-body text-sm text-white">{cliente}</p>
            <p className="font-body text-sm text-white/60">{titulo}</p>
          </div>

          {sinArmado ? (
            <div className="bg-amber/10 border border-amber/30 rounded-xl p-4">
              <p className="font-body text-sm text-amber">
                Esta cotización no está armada: no tiene partidas en el cotizador.
              </p>
              <p className="font-body text-xs text-white/50 mt-2">
                Las cargadas del control de 2026 son así — su monto se capturó a mano. Puedes
                armarla aquí, o mandarla a revisión como está: entonces no se congela nada, porque
                no hay nada que calcular.
              </p>
            </div>
          ) : (
            <>
              {/* La tabla, como la del documento */}
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left border-b border-white/20">
                    <th className={`${etiqueta} font-normal pb-2`}>#</th>
                    <th className={`${etiqueta} font-normal pb-2`}>Concepto</th>
                    <th className={`${etiqueta} font-normal pb-2 text-right`}>Cant.</th>
                    <th className={`${etiqueta} font-normal pb-2`}>Unidad</th>
                    <th className={`${etiqueta} font-normal pb-2 text-right`}>P. unitario</th>
                    <th className={`${etiqueta} font-normal pb-2 text-right`}>Importe</th>
                  </tr>
                </thead>
                <tbody>
                  {resultado.partidas.map((p, i) => (
                    <tr key={p.id} className="border-b border-white/5 align-top">
                      <td className="py-2 font-mono text-xs text-white/40">{i + 1}</td>
                      <td className="py-2 font-body text-sm text-white">{p.titulo || "—"}</td>
                      <td className="py-2 font-mono text-xs text-white/70 text-right tabular-nums">
                        {cantidadParaDocumento(p.cantidad)}
                      </td>
                      <td className="py-2 font-body text-xs text-white/50">
                        {unidadParaDocumento(p.unidad, p.cantidad)}
                      </td>
                      <td className="py-2 font-mono text-xs text-white text-right tabular-nums">
                        {pesos(p.precioUnitario)}
                      </td>
                      <td className="py-2 font-mono text-xs text-white text-right tabular-nums">
                        {pesos(p.importe)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* En «Totales por partida» no hay un total único que enseñar. */}
              {avisoDeVistaPrevia(resultado) ? (
                <p className="font-body text-sm text-amber bg-amber/15 rounded-lg px-3 py-2">
                  {avisoDeVistaPrevia(resultado)}
                </p>
              ) : (
                <>
              <dl className="space-y-1 font-mono text-sm max-w-xs ml-auto">
                <div className="flex justify-between gap-6">
                  <dt className="text-white/50">Subtotal</dt>
                  <dd className="text-white tabular-nums">{conMoneda(resultado.subtotal, resultado.moneda)}</dd>
                </div>
                <div className="flex justify-between gap-6">
                  <dt className="text-white/50">IVA {armado.ivaPct} %</dt>
                  <dd className="text-white tabular-nums">{conMoneda(resultado.iva, resultado.moneda)}</dd>
                </div>
                <div className="flex justify-between gap-6 border-t border-white/20 pt-1">
                  <dt className="text-white font-bold">Total</dt>
                  <dd className="text-white font-bold tabular-nums">
                    {conMoneda(resultado.total, resultado.moneda)}
                  </dd>
                </div>
              </dl>

              <p className="font-body text-sm text-white/70 border-t border-white/10 pt-3">
                {importeEnLetra(resultado.total, resultado.moneda)}
              </p>
                </>
              )}

              {/* Condiciones */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className={etiqueta}>Forma de pago</p>
                  <p className="font-body text-sm text-white/80">{armado.condiciones.pago}</p>
                </div>
                <div>
                  <p className={etiqueta}>Tiempo de entrega</p>
                  <p className="font-body text-sm text-white/80">{armado.condiciones.entrega}</p>
                </div>
                {armado.condiciones.lugar && (
                  <div>
                    <p className={etiqueta}>Lugar de entrega</p>
                    <p className="font-body text-sm text-white/80">{armado.condiciones.lugar}</p>
                  </div>
                )}
                <div>
                  <p className={etiqueta}>Vigencia</p>
                  <p className="font-body text-sm text-white/80">
                    {armado.condiciones.vigenciaDias} días
                  </p>
                </div>
              </div>

              {normas.length > 0 && (
                <div>
                  <p className={etiqueta}>Documentos aplicables ({normas.length})</p>
                  {/* El nombre completo, como sale en el PDF. El id es una
                      llave interna y no significa nada para quien lee. */}
                  <ul className="mt-1 space-y-0.5">
                    {normas.map((n) => (
                      <li key={n.id} className="font-body text-xs text-white/60">
                        · {n.texto}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Lo que el motor tenga que decir, antes de congelar */}
              {resultado.avisos.length > 0 && (
                <ul className="space-y-1">
                  {resultado.avisos.map((a, i) => (
                    <li key={i} className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2">
                      {a}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {/**
            * Lo que falta, con dónde se captura cada cosa.
            *
            * El documento imprime `⟨falta⟩` donde no hay dato — visible a
            * propósito— y esa marca no tiene por qué llegarle al revisor ni al
            * cliente. Decir solo "faltan datos" obligaría a buscarlos por las
            * cuatro secciones de la pantalla.
            */}
          {faltantes.length > 0 && (
            <div className="bg-danger/10 border border-danger/30 rounded-xl p-4">
              <p className="font-body text-sm text-danger">
                Todavía no se puede mandar: el documento saldría con{" "}
                <span className="font-mono">{FALTA_DATO}</span> a la vista.
              </p>
              <ul className="mt-2 space-y-1">
                {faltantes.map((f) => (
                  <li key={f.marcador} className="font-body text-xs text-white/60">
                    · Falta <span className="text-white/90">{f.que}</span> — se captura {f.donde}.
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/**
            * La nota para el revisor.
            *
            * Va **solo en el correo**, y eso se dice aquí y no en un manual:
            * quien la escribe tiene que saber, mientras la escribe, que el
            * cliente no la va a leer. Si no, acabaría usándose para decirle
            * algo al cliente que nunca le llega.
            */}
          <div className="border-t border-white/10 pt-3">
            <label className="block">
              <span className={etiqueta}>Nota para el revisor (opcional)</span>
              <textarea
                value={nota}
                onChange={(e) => onNota(e.target.value.slice(0, LARGO_MAXIMO_NOTA))}
                rows={2}
                maxLength={LARGO_MAXIMO_NOTA}
                placeholder="Ej. El cliente pidió el precio sin los viáticos; va en el ajuste de la partida 2."
                className={`${input} mt-1`}
              />
            </label>
            <div className="flex justify-between gap-3 mt-1">
              <span className="font-body text-[10px] text-white/30">
                Solo va en el correo al revisor: no aparece en la cotización ni en el PDF.
              </span>
              {nota.length > 0 && (
                <span className="font-mono text-[10px] text-white/30 tabular-nums shrink-0">
                  {nota.length} / {LARGO_MAXIMO_NOTA}
                </span>
              )}
            </div>
          </div>

          {error && <p className="font-mono text-xs text-danger">{error}</p>}
        </div>

        {/* Confirmar */}
        <div className="sticky bottom-0 bg-navy/95 backdrop-blur border-t border-white/10 px-5 py-4 flex flex-wrap items-center gap-3">
          <p className="flex-1 min-w-[220px] font-body text-xs text-white/50">
            {bloqueo
              ? bloqueo
              : faltantes.length > 0
              ? `Captura ${faltantes.length === 1 ? "el dato que falta" : "los datos que faltan"} y vuelve: el botón se enciende solo.`
              : sinArmado
                ? "Al mandarla, el revisor la verá tal como está."
                : "Al mandarla, estos importes se congelan y se genera el PDF definitivo, que es el que se revisa y se envía. Tarda unos segundos."}
          </p>
          <button className={btnGhost} onClick={onCerrar}>
            Seguir editando
          </button>
          <button
            className={btnPrimary}
            disabled={enviando || faltantes.length > 0 || bloqueo !== null}
            onClick={onMandar}
          >
            {enviando ? (sinArmado ? "Mandando…" : "Generando el PDF y mandando a revisión…") : "Mandar a revisión"}
          </button>
        </div>
      </div>
    </div>
  );
}
