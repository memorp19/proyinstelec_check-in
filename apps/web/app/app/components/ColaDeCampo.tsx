"use client";

import { useCallback, useEffect, useState } from "react";
import {
  EVENTO_COLA,
  EVENTO_DESPERTAR,
  EVENTO_ERROR,
  cerrarErrorDeCola,
  contarCola,
  erroresDeCola,
  porQueNoSube,
  procesarCola,
  type ErrorDeCola,
} from "@/src/lib/sync-queue";

/**
 * Manda la cola de la app de campo sola (`procesarCola`): al abrir la app, al
 * volver la señal, al volver a verla, cuando se registra algo nuevo, y cada
 * minuto mientras falte algo, porque la señal puede volver sin que el
 * navegador avise. Va en el layout de `/app`.
 *
 * Lo que el servidor pidió reintentar espera cada vez más (`esperaTras`); al
 * abrir la app y al volver la señal se fuerza, porque eso sí cambia algo.
 */
export function ProcesadorCola() {
  useEffect(() => {
    const procesar = (forzar = false) => {
      if (navigator.onLine === false) return;
      void procesarCola(undefined, { forzar }).catch((err) => console.error("[cola-campo]", err));
    };
    const alVolverLaSenal = () => procesar(true);
    const alDespertar = () => procesar();
    const alVerse = () => {
      if (document.visibilityState === "visible") procesar();
    };
    const revisar = () => {
      contarCola()
        .then((c) => {
          if (c.registros + c.fotos > 0) procesar();
        })
        .catch(() => {});
    };

    window.addEventListener("online", alVolverLaSenal);
    window.addEventListener(EVENTO_DESPERTAR, alDespertar);
    document.addEventListener("visibilitychange", alVerse);
    const intervalo = window.setInterval(revisar, 60_000);
    procesar(true);
    return () => {
      window.removeEventListener("online", alVolverLaSenal);
      window.removeEventListener(EVENTO_DESPERTAR, alDespertar);
      document.removeEventListener("visibilitychange", alVerse);
      window.clearInterval(intervalo);
    };
  }, []);

  return null;
}

/**
 * Lo que la pantalla necesita saber de la cola: cuánto falta, si hay señal, y
 * qué falló. Lo que la cola no pudo mandar vive en IndexedDB
 * (`erroresDeCola`): sigue a la vista después de recargar, hasta que la
 * persona lo cierra. `errores` es lo que falló fuera de la cola.
 */
export function useCola() {
  const [cuenta, setCuenta] = useState({ registros: 0, fotos: 0 });
  const [enLinea, setEnLinea] = useState(true);
  const [errores, setErrores] = useState<string[]>([]);
  const [guardados, setGuardados] = useState<ErrorDeCola[]>([]);
  const [atorado, setAtorado] = useState<string | null>(null);

  useEffect(() => {
    setEnLinea(navigator.onLine !== false);
    const recontar = () => {
      contarCola().then(setCuenta).catch(() => {});
      erroresDeCola().then(setGuardados).catch(() => {});
      porQueNoSube().then(setAtorado).catch(() => {});
    };
    const alError = (e: Event) => {
      const mensaje = (e as CustomEvent<{ mensaje?: string }>).detail?.mensaje;
      if (mensaje) setErrores((antes) => [...antes, mensaje]);
    };
    const conRed = () => setEnLinea(true);
    const sinRed = () => setEnLinea(false);

    window.addEventListener(EVENTO_COLA, recontar);
    window.addEventListener(EVENTO_ERROR, alError);
    window.addEventListener("online", conRed);
    window.addEventListener("offline", sinRed);
    recontar();
    return () => {
      window.removeEventListener(EVENTO_COLA, recontar);
      window.removeEventListener(EVENTO_ERROR, alError);
      window.removeEventListener("online", conRed);
      window.removeEventListener("offline", sinRed);
    };
  }, []);

  const quitarError = useCallback((i: number) => setErrores((antes) => antes.filter((_, j) => j !== i)), []);
  // Al cerrarlo se quita de IndexedDB; EVENTO_COLA vuelve a leer la lista.
  const cerrarGuardado = useCallback((id: string) => {
    void cerrarErrorDeCola(id).catch(() => {});
  }, []);

  return { ...cuenta, enLinea, errores, quitarError, guardados, cerrarGuardado, atorado };
}
