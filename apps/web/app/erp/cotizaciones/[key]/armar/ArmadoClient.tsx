"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  calcularCotizacion,
  entradaDeArmado,
  motivoParaNoMandarARevision,
  motivoParaNoVerDocumento,
  MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA,
  totalesVisibles,
  type Armado,
  type Desfase,
  type ResultadoCotizacion,
  type ServicioCatalogo,
} from "@/src/lib/cotizador";
import { faltantesDelDocumento } from "@/src/lib/cotizador/docs/valores";
import { Partidas } from "./secciones/Partidas";
import { Gastos } from "./secciones/Gastos";
import { MonedaYAsesoria } from "./secciones/MonedaYAsesoria";
import { Condiciones } from "./secciones/Condiciones";
import { Documento } from "./secciones/Documento";
import { Totales } from "./secciones/Totales";
import { ActualizarPrecios } from "./secciones/ActualizarPrecios";
import { VistaPrevia } from "./secciones/VistaPrevia";
import { VisorDocumento, type DocumentoGenerado } from "./secciones/VisorDocumento";
import { btnGhost, btnPrimary, etiqueta, tarjeta } from "./ui";

// ── Lo que manda la API ───────────────────────────────────────────────────────

interface Cot {
  numero: number;
  anio: number;
  version: number;
  folio: string;
  cliente: string;
  titulo: string;
  estatus: string;
  elaboro: string;
}

interface Respuesta {
  cotizacion: Cot;
  armado: Armado;
  desfases: Desfase[];
  avisos: string[];
  llenadoAutomatico: Array<"contacto" | "textos">;
  congelado: { total: string; letra: string; congeladoAt: string } | null;
  /** El PDF definitivo, desde REVISION en adelante; `null` si no tiene uno que valga. */
  pdfDefinitivoUrl: string | null;
  actualizadoEn: string | null;
  acceso: { puedeVer: boolean; puedeEditar: boolean; motivo: string };
  catalogo: ServicioCatalogo[];
}

type Guardado =
  | { estado: "limpio"; hora: string | null }
  | { estado: "pendiente" }
  | { estado: "guardando" }
  | { estado: "error"; motivo: string }
  | { estado: "conflicto" };

/** Lo que se espera a que la gente deje de teclear antes de guardar. */
const ESPERA_AUTOGUARDADO_MS = 2500;

const hora = () => new Date().toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

/** Los mismos colores de estatus que en el listado, para no aprender dos. */
const BADGE: Record<string, string> = {
  PROCESO: "bg-amber-500/20 border-amber-400/30 text-amber-300",
  REVISION: "bg-blue/20 border-blue/30 text-blue-mid",
  ENVIADA: "bg-purple-500/20 border-purple-400/30 text-purple-300",
  ASIGNADA: "bg-green/20 border-green/30 text-green",
  "NO ASIGNADA": "bg-white/5 border-white/20 text-white/40",
  CANCELADA: "bg-red-500/20 border-red-400/30 text-red-400",
};
const badge = (e: string) => BADGE[e] ?? "bg-white/10 border-white/20 text-white/50";

export function ArmadoClient({
  cotKey,
  version,
  abrirVistaPrevia = false,
}: {
  cotKey: string;
  version: number;
  /** Se llega desde el botón de la tarjeta: abre directo la vista previa. */
  abrirVistaPrevia?: boolean;
}) {
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [armado, setArmado] = useState<Armado | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [guardado, setGuardado] = useState<Guardado>({ estado: "limpio", hora: null });
  const [enviando, setEnviando] = useState(false);
  const [resultadoEnvio, setResultadoEnvio] = useState<{
    total: number;
    letra: string;
    avisos: string[];
    /** El PDF definitivo que se acaba de generar; no lo hay si la versión no tenía armado. */
    pdfUrl?: string;
  } | null>(null);
  const [verPrecios, setVerPrecios] = useState(false);
  const [generando, setGenerando] = useState(false);
  const [documento, setDocumento] = useState<DocumentoGenerado | null>(null);
  const [errorDocumento, setErrorDocumento] = useState<string | null>(null);
  const [verPrevia, setVerPrevia] = useState(abrirVistaPrevia);
  /**
   * El recado para quien revisa. Vive solo aquí, en el estado de la pantalla:
   * no se autoguarda ni entra al armado, porque no es parte de la cotización.
   */
  const [nota, setNota] = useState("");

  /**
   * La marca de tiempo del último guardado aceptado. Va en una ref y no en el
   * estado porque el temporizador del autoguardado la lee cuando dispara, y
   * con estado se quedaría con la de cuando se programó.
   */
  const actualizadoEn = useRef<string | null>(null);
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Carga ───────────────────────────────────────────────────────────────────
  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const r = await fetch(`/api/erp/cotizaciones/${cotKey}/armado?version=${version}`);
      const cuerpo = await r.json();
      if (!r.ok) throw new Error(cuerpo.error ?? "No se pudo cargar");
      setDatos(cuerpo);
      setArmado(cuerpo.armado);
      actualizadoEn.current = cuerpo.actualizadoEn;
      setGuardado({ estado: "limpio", hora: null });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [cotKey, version]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // ── Totales en vivo ─────────────────────────────────────────────────────────
  /**
   * Se calculan **en la pantalla**, con el mismo motor que usa el congelado.
   * Es lo que convierte el cotizador en una herramienta de decisión: se ve el
   * efecto de mover una cantidad antes de guardar nada. Y como el motor es
   * puro, los números son los mismos que saldrán al congelar.
   */
  const resultado: ResultadoCotizacion | null = useMemo(
    () => (armado ? calcularCotizacion(entradaDeArmado(armado)) : null),
    [armado],
  );

  // Lo que el servidor rechazaría con 422, dicho antes de intentarlo. La
  // pantalla solo avisa y apaga el botón; quien decide es la ruta.
  const bloqueoDocumento = useMemo(
    () => (armado ? motivoParaNoVerDocumento(entradaDeArmado(armado)) : null),
    [armado],
  );
  const bloqueoRevision = useMemo(
    () => (armado ? motivoParaNoMandarARevision(entradaDeArmado(armado)) : null),
    [armado],
  );
  // El total de la cabecera y de la tarjeta: en «Totales por partida», uno por
  // moneda o el de la alternativa que cuenta (ver `totalesVisibles`).
  const totales = useMemo(
    () => (armado && resultado ? totalesVisibles(resultado, armado.tipoCambio?.valor) : []),
    [armado, resultado],
  );
  const cifra = (n: number) => `$${n.toLocaleString("es-MX", { minimumFractionDigits: 2 })}`;

  /**
   * Los datos que saldrían como `⟨falta⟩` en el documento.
   *
   * Se calculan aquí, con la misma función pura que usa el generador, y no
   * pidiéndoselos al servidor: así el aviso aparece mientras se escribe, y no
   * al dar al botón. Quien bloquea de verdad es la ruta — esto solo evita el
   * viaje y dice dónde se captura cada cosa.
   *
   * Las que no pasaron por el cotizador no tienen documento que generar, así
   * que tampoco tienen nada que les falte.
   */
  const faltantes = useMemo(
    () =>
      armado && datos && armado.partidas.length > 0
        ? faltantesDelDocumento({
            cliente: datos.cotizacion.cliente,
            titulo: datos.cotizacion.titulo,
            folio: datos.cotizacion.folio,
            documento: armado.documento,
            condiciones: armado.condiciones,
          })
        : [],
    [armado, datos],
  );

  /**
   * Si se manda por la ruta de las importadas: sin partidas y sin nada
   * congelado. Es la regla del servidor (`seArmoEnElCotizador`): una que se
   * congeló alguna vez es del cotizador aunque se haya quedado sin partidas, y
   * la ruta de las importadas la rechaza. La del cotizador dice qué falta.
   */
  const sinArmado = !!armado && armado.partidas.length === 0 && !datos?.congelado;

  // ── Autoguardado ────────────────────────────────────────────────────────────
  const guardar = useCallback(
    async (actual: Armado) => {
      setGuardado({ estado: "guardando" });
      try {
        const r = await fetch(`/api/erp/cotizaciones/${cotKey}/armado`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ armado: actual, actualizadoEn: actualizadoEn.current }),
        });
        const cuerpo = await r.json();
        if (r.status === 409) {
          setGuardado({ estado: "conflicto" });
          return;
        }
        if (!r.ok) throw new Error(cuerpo.error ?? "No se pudo guardar");
        actualizadoEn.current = cuerpo.actualizadoEn;
        setGuardado({ estado: "limpio", hora: hora() });
      } catch (e) {
        setGuardado({ estado: "error", motivo: (e as Error).message });
      }
    },
    [cotKey],
  );

  /** Cada cambio reprograma el guardado: se guarda cuando se deja de teclear. */
  const cambiar = useCallback(
    (siguiente: Armado) => {
      setArmado(siguiente);
      if (!datos?.acceso.puedeEditar) return;
      setGuardado({ estado: "pendiente" });
      if (temporizador.current) clearTimeout(temporizador.current);
      temporizador.current = setTimeout(() => void guardar(siguiente), ESPERA_AUTOGUARDADO_MS);
    },
    [datos?.acceso.puedeEditar, guardar],
  );

  // Lo que esté pendiente al salir de la pantalla se guarda ya.
  useEffect(() => {
    return () => {
      if (temporizador.current) clearTimeout(temporizador.current);
    };
  }, []);

  const guardarYa = useCallback(async () => {
    if (temporizador.current) clearTimeout(temporizador.current);
    if (armado) await guardar(armado);
  }, [armado, guardar]);

  // ── Ver cotización: generar el documento y el PDF ───────────────────────────
  /**
   * Se guarda antes de generar. El documento se arma con lo que hay en la
   * base, no con lo que hay en la pantalla: sin guardar primero saldría un PDF
   * sin el último cambio y nadie entendería por qué.
   *
   * Tarda unos siete segundos —cinco viajes a Google— así que el botón dice
   * lo que está pasando en vez de quedarse mudo.
   */
  const generarCotizacion = useCallback(async () => {
    if (!armado) return;
    setGenerando(true);
    setErrorDocumento(null);
    try {
      await guardarYa();

      const r = await fetch(`/api/erp/cotizaciones/${cotKey}/documento`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      const cuerpo = await r.json();
      if (!r.ok) throw new Error(cuerpo.error ?? "No se pudo generar la cotización");

      setDocumento(cuerpo as DocumentoGenerado);
    } catch (e) {
      setErrorDocumento((e as Error).message);
    } finally {
      setGenerando(false);
    }
  }, [armado, cotKey, guardarYa, version]);

  // ── Mandar a revisión, desde la vista previa ────────────────────────────────
  /**
   * Dos caminos, y el que se toma depende de si hay algo que congelar.
   *
   * Con partidas, la ruta del cotizador: calcula, congela y manda. Sin ellas
   * ni nada congelado (`sinArmado`) —las que se cargaron del control de 2026
   * nunca pasaron por aquí— la ruta de siempre, que solo cambia el estatus.
   * Congelar una cotización vacía guardaría un total de cero y lo daría por
   * bueno.
   */
  const mandarARevision = useCallback(async () => {
    if (!armado) return;
    // Sin forma de saltarlo: el botón está apagado, y si alguien llegara aquí
    // igual, la ruta responde 422.
    if (faltantes.length > 0) return;
    setEnviando(true);
    setError(null);
    try {
      if (!sinArmado) await guardarYa();

      const ruta = sinArmado
        ? `/api/erp/cotizaciones/${cotKey}/revision`
        : `/api/erp/cotizaciones/${cotKey}/armado/revision`;

      const r = await fetch(ruta, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, nota }),
      });
      const cuerpo = await r.json();
      if (!r.ok) throw new Error(cuerpo.error ?? "No se pudo mandar a revisión");

      setVerPrevia(false);
      // Ya viajó en el correo: dejarla escrita haría que la siguiente versión
      // saliera con el recado de la anterior.
      setNota("");
      setResultadoEnvio({
        total: cuerpo.total ?? 0,
        letra: cuerpo.letra ?? "",
        avisos: cuerpo.avisos ?? [],
        pdfUrl: cuerpo.pdfUrl,
      });
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  }, [armado, cargar, cotKey, faltantes, guardarYa, nota, sinArmado, version]);

  // ── Dibujo ──────────────────────────────────────────────────────────────────
  if (cargando) {
    return <p className="p-6 font-mono text-sm text-white/40">Cargando la cotización…</p>;
  }
  if (error && !datos) {
    return <p className="p-6 font-mono text-sm text-danger">{error}</p>;
  }
  if (!datos || !armado || !resultado) return null;

  const { cotizacion, acceso, catalogo, desfases, congelado } = datos;
  const soloLectura = !acceso.puedeEditar;

  return (
    <main className="min-h-screen bg-navy text-white pb-24">
      {/**
        * El encabezado, con el total grande a la derecha.
        *
        * Es la cifra que se mira cada vez que se toca un número, y estaba al
        * final de la pantalla: había que bajar para ver el efecto de lo que se
        * acababa de escribir arriba. Pegado y a la vista, el cotizador se
        * vuelve una herramienta de decisión.
        */}
      <header className="sticky top-0 z-20 bg-navy/95 backdrop-blur border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <a href="/erp/cotizaciones" className={btnGhost}>
            ← Cotizaciones
          </a>

          <div className="flex-1 min-w-[180px]">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="font-mono text-sm text-white">{cotizacion.folio}</p>
              <span className={`font-mono text-[9px] px-2 py-0.5 rounded-full border ${badge(cotizacion.estatus)}`}>
                {cotizacion.estatus}
              </span>
              {congelado && (
                <span className="font-mono text-[9px] px-2 py-0.5 rounded-full bg-blue/20 border border-blue/30 text-blue-mid">
                  CONGELADA
                </span>
              )}
            </div>
            <p className="font-body text-xs text-white/50 truncate">
              {cotizacion.cliente} · {cotizacion.titulo}
            </p>
          </div>

          <EstadoGuardado guardado={guardado} soloLectura={soloLectura} onRecargar={cargar} />

          {totales.length === 0 && (
            <p className="font-body text-xs text-white/50 text-right shrink-0 max-w-[12rem]">
              {MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA}
            </p>
          )}
          {totales.map((t) => (
            <div key={t.moneda} className="text-right shrink-0">
              <p className="font-mono text-[9px] text-white/40 uppercase tracking-widest">{t.etiqueta}</p>
              <p className="font-head text-2xl font-bold text-white leading-none tabular-nums">{cifra(t.total)}</p>
            </div>
          ))}
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
        {/**
          * Lo que acaba de pasar, arriba. Al mandar, la pantalla se recarga y
          * queda al principio; hasta abajo, este recuadro no se veía.
          */}
        {resultadoEnvio && (
          <div className={`${tarjeta} p-4 bg-green/10 border-green/30`}>
            <p className="font-mono text-sm text-green">
              Mandada a revisión: congelada en ${resultadoEnvio.total.toLocaleString("es-MX", { minimumFractionDigits: 2 })}
            </p>
            <p className="font-body text-xs text-white/60 mt-1">{resultadoEnvio.letra}</p>
            {/* El enlace vive en «Importes congelados», que sale de la base.
                Este es por si la recarga falló y ese recuadro no lo trae. */}
            {resultadoEnvio.pdfUrl && !datos.pdfDefinitivoUrl && (
              <a
                href={resultadoEnvio.pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block font-mono text-xs text-green underline mt-2"
              >
                Ver el PDF definitivo
              </a>
            )}
            {resultadoEnvio.avisos.map((a, i) => (
              <p key={i} className="font-body text-xs text-amber mt-1">
                {a}
              </p>
            ))}
          </div>
        )}

        {soloLectura && (
          <div className={`${tarjeta} p-4 bg-amber/10 border-amber/30`}>
            <p className={etiqueta}>Solo lectura</p>
            <p className="font-body text-sm text-amber mt-1">{acceso.motivo}</p>
          </div>
        )}

        {congelado && (
          <div className={`${tarjeta} p-4 flex flex-wrap items-start gap-4`}>
            <div className="flex-1 min-w-[240px]">
              <p className={etiqueta}>Importes congelados</p>
              <p className="font-mono text-sm text-white mt-1">
                ${Number(congelado.total).toLocaleString("es-MX", { minimumFractionDigits: 2 })} ·{" "}
                {new Date(congelado.congeladoAt).toLocaleString("es-MX")}
              </p>
              <p className="font-body text-xs text-white/50 mt-1">{congelado.letra}</p>
              <p className="font-body text-xs text-white/40 mt-2">
                Es lo que se guardó al mandarla a revisión. Lo de abajo se recalcula al vuelo: si no
                coinciden, el catálogo cambió desde entonces y el documento sigue valiendo el congelado.
              </p>
            </div>
            {/* El PDF que sale de lo congelado: el que se revisa y se envía. */}
            {datos.pdfDefinitivoUrl && (
              <a
                href={datos.pdfDefinitivoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${btnPrimary} shrink-0 inline-flex items-center`}
              >
                Ver el PDF definitivo
              </a>
            )}
          </div>
        )}

        {datos.avisos.length > 0 && (
          <div className={`${tarjeta} p-4 bg-amber/10 border-amber/30`}>
            {datos.avisos.map((a, i) => (
              <p key={i} className="font-body text-xs text-amber">
                {a}
              </p>
            ))}
          </div>
        )}

        {desfases.length > 0 && (
          <ActualizarPrecios
            abierto={verPrecios}
            onAbrir={() => setVerPrecios(true)}
            onCerrar={() => setVerPrecios(false)}
            desfases={desfases}
            cotKey={cotKey}
            version={version}
            soloLectura={soloLectura}
            onAplicado={cargar}
          />
        )}

        <Partidas
          armado={armado}
          resultado={resultado}
          catalogo={catalogo}
          soloLectura={soloLectura}
          onCambio={cambiar}
        />

        <Gastos armado={armado} resultado={resultado} catalogo={catalogo} soloLectura={soloLectura} onCambio={cambiar} />

        <MonedaYAsesoria armado={armado} resultado={resultado} soloLectura={soloLectura} onCambio={cambiar} />

        <Totales armado={armado} resultado={resultado} />

        <Condiciones armado={armado} soloLectura={soloLectura} onCambio={cambiar} />

        <Documento
          armado={armado}
          cliente={cotizacion.cliente}
          titulo={cotizacion.titulo}
          soloLectura={soloLectura}
          llenadoAutomatico={datos.llenadoAutomatico ?? []}
          onCambio={cambiar}
        />

        {/* El último paso: leer lo que se va a mandar */}
        {!soloLectura && (
          <div className={`${tarjeta} p-4 flex flex-wrap items-center gap-4`}>
            <div className="flex-1 min-w-[240px]">
              <p className={etiqueta}>Vista previa</p>
              <p className="font-body text-xs text-white/50 mt-1">
                Lo que va a ver el cliente. Desde ahí se manda a revisión, y ahí es donde los
                importes se congelan.
              </p>
            </div>
            <p className="font-mono text-sm text-white">
              {totales.length === 0
                ? MOTIVO_SIN_ALTERNATIVA_QUE_CUENTA
                : totales.map((t) => `${cifra(t.total)} ${t.moneda}`).join(" · ")}
            </p>
            <button className={btnPrimary} onClick={() => setVerPrevia(true)}>
              Vista previa
            </button>
          </div>
        )}

        {/**
          * El documento de verdad, no el resumen.
          *
          * Solo en PROCESO y con partidas: una versión ya mandada a revisión
          * tiene su documento —el que el cliente recibió— y rehacerlo desde
          * aquí lo sustituiría por otro con precios que pudieron moverse.
          */}
        {!soloLectura && cotizacion.estatus === "PROCESO" && armado.partidas.length > 0 && (
          <div className={`${tarjeta} p-4 flex flex-wrap items-center gap-4`}>
            <div className="flex-1 min-w-[240px]">
              <p className={etiqueta}>Cotización en PDF</p>
              <p className="font-body text-xs text-white/50 mt-1">
                El documento con el formato de la empresa, en la carpeta de la cotización. Tarda
                unos segundos: son varias idas y vueltas a Google.
              </p>
              {errorDocumento && (
                <p className="font-body text-xs text-danger bg-danger/15 rounded-lg px-3 py-2 mt-2">
                  {errorDocumento}
                </p>
              )}
              {bloqueoDocumento && (
                <p className="font-body text-xs text-amber bg-amber/15 rounded-lg px-3 py-2 mt-2">
                  {bloqueoDocumento}
                </p>
              )}
            </div>
            <button
              className={btnPrimary}
              disabled={generando || bloqueoDocumento !== null}
              onClick={() => void generarCotizacion()}
            >
              {generando ? "Generando el documento…" : "Ver cotización"}
            </button>
          </div>
        )}

        {verPrevia && (
          <VistaPrevia
            armado={armado}
            resultado={resultado}
            cliente={cotizacion.cliente}
            titulo={cotizacion.titulo}
            folio={cotizacion.folio}
            sinArmado={sinArmado}
            faltantes={faltantes}
            bloqueo={bloqueoRevision}
            nota={nota}
            onNota={setNota}
            enviando={enviando}
            error={error}
            onCerrar={() => setVerPrevia(false)}
            onMandar={() => void mandarARevision()}
          />
        )}

        {documento && (
          <VisorDocumento
            documento={documento}
            generando={generando}
            onCerrar={() => setDocumento(null)}
            onRegenerar={() => void generarCotizacion()}
          />
        )}

        {error && <p className="font-mono text-xs text-danger">{error}</p>}

      </div>
    </main>
  );
}

// ── El indicador de guardado ──────────────────────────────────────────────────

function EstadoGuardado({
  guardado,
  soloLectura,
  onRecargar,
}: {
  guardado: Guardado;
  soloLectura: boolean;
  onRecargar: () => void;
}) {
  if (soloLectura) return <span className="font-mono text-[10px] text-white/30">Solo lectura</span>;

  if (guardado.estado === "conflicto") {
    return (
      <div className="flex items-center gap-2">
        <span className="font-mono text-[10px] text-danger">
          Alguien más la guardó mientras editabas
        </span>
        <button className={btnGhost} onClick={onRecargar}>
          Recargar
        </button>
      </div>
    );
  }
  if (guardado.estado === "error") {
    return <span className="font-mono text-[10px] text-danger">No se guardó: {guardado.motivo}</span>;
  }
  if (guardado.estado === "guardando") {
    return <span className="font-mono text-[10px] text-white/40">Guardando…</span>;
  }
  if (guardado.estado === "pendiente") {
    return <span className="font-mono text-[10px] text-amber">Sin guardar</span>;
  }
  return (
    <span className="font-mono text-[10px] text-white/40">
      {guardado.hora ? `Guardado a las ${guardado.hora}` : "Sin cambios"}
    </span>
  );
}
