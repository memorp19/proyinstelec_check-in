/**
 * El «-» en la columna de orden de compra: **sin número de OC**.
 *
 * Viene del ERP viejo, capturado a mano (y por «OT directa: No» del Apps
 * Script). En 2026 hay 22 y 21 se facturaron sin número de OC. El Apps Script,
 * al leer, lo trata como celda vacía, y aquí se hace igual: si el cliente emite
 * después su OC, se registra encima del «-» por el flujo normal, sin pedir el
 * permiso de modificar.
 *
 * Sin dependencias a propósito: lo usan la lib del servidor, el importador y
 * la pantalla de cotizaciones (cliente).
 */
export const OC_GUION = "-";

export function esOcGuion(oc: string | null | undefined): boolean {
  return (oc ?? "").trim() === OC_GUION;
}

/**
 * ¿Falta el número de OC? Vacía o «-».
 *
 * Decide si una ASIGNADA ofrece «Registrar OC» y si el servidor la deja
 * registrar: las dos preguntas deben dar lo mismo, o el botón aparece donde
 * la API rechaza.
 */
export function faltaNumeroDeOc(oc: string | null | undefined): boolean {
  return !(oc ?? "").trim() || esOcGuion(oc);
}
