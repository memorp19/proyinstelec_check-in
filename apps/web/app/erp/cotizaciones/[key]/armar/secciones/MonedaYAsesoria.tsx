"use client";

import { useState } from "react";
import {
  cambiarModo,
  cambiarMonedaDeCotizacion,
  juntarAvisos,
  MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA,
  MOTIVO_SIN_DOCUMENTO_POR_PARTIDA,
  totalesVisibles,
  type Armado,
  type ResultadoCotizacion,
} from "@/src/lib/cotizador";
import { aNumero, btnGhost, campoNum, etiqueta, input, inputNum, tarjeta } from "../ui";

/**
 * Moneda, tipo de cambio y asesoría.
 *
 * El tipo de cambio se pide a Banxico cuando hace falta —cuando conviven dos
 * monedas—, y si no se puede, se captura. Un servicio externo caído no detiene
 * una cotización.
 */
export function MonedaYAsesoria({
  armado,
  resultado,
  soloLectura,
  onCambio,
}: {
  armado: Armado;
  resultado: ResultadoCotizacion;
  soloLectura: boolean;
  onCambio: (a: Armado) => void;
}) {
  const [consultando, setConsultando] = useState(false);
  const [mensajeFix, setMensajeFix] = useState<string | null>(null);
  // Lo que se borró al cambiar de modo o de moneda (precio final, ajuste), para
  // recapturarlo. Se acumula hasta que alguien pulse «Entendido».
  const [avisos, setAvisos] = useState<string[]>([]);

  const porPartida = armado.modo === "POR_PARTIDA";
  const conviven =
    armado.monedaGastos !== armado.moneda ||
    (porPartida && armado.partidas.some((p) => p.moneda && p.moneda !== armado.moneda)) ||
    armado.partidas.some((p) => p.conceptos.some((c) => c.monedaCosto && c.monedaCosto !== armado.moneda)) ||
    armado.gastos.some((g) => g.monedaCosto && g.monedaCosto !== armado.monedaGastos);

  const pedirFix = async () => {
    setConsultando(true);
    setMensajeFix(null);
    try {
      const r = await fetch("/api/erp/tipo-cambio");
      const cuerpo = await r.json();
      if (cuerpo.ok) {
        onCambio({
          ...armado,
          tipoCambio: { valor: cuerpo.valor, origen: "BANXICO", motivo: `FIX del ${cuerpo.fecha}` },
        });
        setMensajeFix(`FIX del ${cuerpo.fecha}: ${cuerpo.valor}`);
      } else {
        setMensajeFix(cuerpo.motivo ?? "No se pudo consultar");
      }
    } catch {
      setMensajeFix("No se pudo consultar. Captúralo a mano.");
    } finally {
      setConsultando(false);
    }
  };

  const tc = armado.tipoCambio;
  const asesorias = totalesVisibles(resultado, tc?.valor);
  const preferenteSinMotivo = tc?.origen === "PREFERENTE" && !tc.motivo?.trim();

  return (
    <section className={`${tarjeta} p-4 space-y-4`}>
      <h2 className="font-head text-xl text-white uppercase tracking-wide">Moneda y asesoría</h2>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <label className="block">
          <span className={etiqueta}>{porPartida ? "Moneda por omisión" : "Moneda de la cotización"}</span>
          <select
            value={armado.moneda}
            disabled={soloLectura}
            onChange={(e) => {
              // Por `cambiarMonedaDeCotizacion`: las partidas que la heredan
              // cambian de moneda, y a pelo sus pesos se leerían como dólares.
              const r = cambiarMonedaDeCotizacion(armado, e.target.value as "MXN" | "USD");
              onCambio(r.armado);
              setAvisos((previos) => juntarAvisos(previos, r.avisos));
            }}
            className={`${input} mt-1`}
          >
            <option value="MXN">MXN</option>
            <option value="USD">USD</option>
          </select>
        </label>

        <label className="block">
          <span className={etiqueta}>{porPartida ? "Asesoría % por omisión" : "Asesoría %"}</span>
          <input
            value={armado.asesoriaPct}
            disabled={soloLectura}
            onChange={(e) => onCambio({ ...armado, asesoriaPct: aNumero(e.target.value) ?? 0 })}
            className={`${inputNum} mt-1`}
            inputMode="decimal"
          />
        </label>

        <label className="block">
          <span className={etiqueta}>IVA %</span>
          <input
            value={armado.ivaPct}
            disabled={soloLectura}
            onChange={(e) => onCambio({ ...armado, ivaPct: aNumero(e.target.value) ?? 0 })}
            className={`${inputNum} mt-1`}
            inputMode="decimal"
          />
        </label>

        <div>
          <p className={etiqueta}>Asesoría repartida</p>
          {/* En «Totales por partida», una por moneda o la de la alternativa
              que cuenta: la del bloque principal sola parecería la de todo. */}
          {asesorias.length === 0 && (
            <p className="font-body text-xs text-white/50 mt-2">{MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA}</p>
          )}
          {asesorias.map((t) => (
            <p key={t.moneda} className="font-mono text-sm text-white mt-2">
              {t.asesoria.toLocaleString("es-MX", { minimumFractionDigits: 2 })}
              {porPartida ? ` ${t.moneda}` : ""}
            </p>
          ))}
        </div>
      </div>

      {/* Cómo cierra. Cambiar de modo no borra la moneda ni el % de cada
          partida: en «Un solo total» se conservan sin usarse, por si se regresa. */}
      <div className="border-t border-white/10 pt-4 space-y-3">
        <p className={etiqueta}>Cómo cierra</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Cómo cierra la cotización">
          {(["GENERAL", "POR_PARTIDA"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={armado.modo === m}
              disabled={soloLectura}
              onClick={() => {
                if (armado.modo === m) return;
                // Por `cambiarModo`: el modo decide la moneda de cada partida, y
                // cambiarlo a pelo leería pesos como dólares.
                const r = cambiarModo(armado, m);
                onCambio(r.armado);
                setAvisos((previos) => juntarAvisos(previos, r.avisos));
              }}
              className={`min-h-tap px-4 rounded-lg font-mono text-xs border transition-colors disabled:opacity-40 ${
                armado.modo === m ? "bg-white/10 border-white/40 text-white" : "border-white/10 text-white/50"
              }`}
            >
              {m === "GENERAL" ? "Un solo total" : "Totales por partida"}
            </button>
          ))}
        </div>

        {avisos.length > 0 && (
          <div className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2 space-y-1">
            {avisos.map((a, i) => (
              <p key={i}>{a}</p>
            ))}
            <button className={btnGhost} onClick={() => setAvisos([])}>
              Entendido
            </button>
          </div>
        )}

        {porPartida && (
          <>
            <label className="flex items-center gap-2 min-h-tap">
              <input
                type="checkbox"
                checked={armado.alternativas}
                disabled={soloLectura}
                onChange={(e) => onCambio({ ...armado, alternativas: e.target.checked })}
                className="w-5 h-5 accent-blue"
              />
              <span className="font-body text-sm text-white/80">Las partidas son alternativas (el cliente toma una)</span>
            </label>
            <p className="font-body text-xs text-white/50">
              Cada partida puede llevar su moneda y su asesoría; si no, toma las de arriba.{" "}
              {armado.alternativas
                ? "Cada alternativa cierra con su total y cuenta la mayor; en monedas distintas se comparan con el tipo de cambio."
                : "Los totales se agrupan por moneda y nunca se suman pesos con dólares."}
            </p>
            <p className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2">{MOTIVO_SIN_DOCUMENTO_POR_PARTIDA}</p>
          </>
        )}
      </div>

      {/* Tipo de cambio */}
      <div className="border-t border-white/10 pt-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className={etiqueta}>Tipo de cambio</span>
            <input
              value={tc?.valor ?? ""}
              disabled={soloLectura}
              onChange={(e) => {
                const valor = aNumero(e.target.value);
                onCambio({
                  ...armado,
                  tipoCambio: valor === null ? null : { valor, origen: tc?.origen ?? "PREFERENTE", motivo: tc?.motivo },
                });
              }}
              placeholder="18.4567"
              className={`${campoNum} mt-1 w-40`}
              inputMode="decimal"
            />
          </label>

          <label className="block">
            <span className={etiqueta}>De dónde sale</span>
            <select
              value={tc?.origen ?? "BANXICO"}
              disabled={soloLectura || !tc}
              onChange={(e) =>
                tc && onCambio({ ...armado, tipoCambio: { ...tc, origen: e.target.value as "BANXICO" | "PREFERENTE" } })
              }
              className={`${input} mt-1`}
            >
              <option value="BANXICO">FIX de Banxico</option>
              <option value="PREFERENTE">Preferente</option>
            </select>
          </label>

          {!soloLectura && (
            <button className={btnGhost} onClick={() => void pedirFix()} disabled={consultando}>
              {consultando ? "Consultando…" : "Traer el FIX de hoy"}
            </button>
          )}
        </div>

        {tc?.origen === "PREFERENTE" && (
          <label className="block">
            <span className={etiqueta}>Motivo del tipo preferente</span>
            <input
              value={tc.motivo ?? ""}
              disabled={soloLectura}
              onChange={(e) => onCambio({ ...armado, tipoCambio: { ...tc, motivo: e.target.value } })}
              placeholder="Tipo pactado con el cliente, banco del cliente…"
              className={`${input} mt-1`}
            />
          </label>
        )}

        {preferenteSinMotivo && (
          <p className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2">
            Un tipo de cambio preferente sin motivo no se puede revisar después. Escribe de dónde sale.
          </p>
        )}

        {conviven && !tc && (
          <p className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2">
            Hay importes en otra moneda y no hay tipo de cambio: esos conceptos no se pueden convertir.
          </p>
        )}

        {mensajeFix && <p className="font-body text-xs text-white/50">{mensajeFix}</p>}
      </div>
    </section>
  );
}
