import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/src/auth";
import { anioEnMexico } from "@/src/lib/anio-mexico";
import { exigirPermiso } from "@/src/lib/permisos";
import { listOTDeAnio, responsablesActivosPorFolio } from "@/src/lib/ot";

/**
 * Listado de órdenes de trabajo de un año, con los responsables activos de
 * cada una (hasta tres) resueltos en una sola consulta extra.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  const rechazo = exigirPermiso(session?.user, "modulo.ot");
  if (rechazo) return NextResponse.json({ error: rechazo.error }, { status: rechazo.status });

  const anioParam = req.nextUrl.searchParams.get("anio");
  // Sin año, el de México, no el del servidor (UTC): ver `anio-mexico.ts`.
  const anio = parseInt(anioParam ?? String(anioEnMexico()), 10);
  if (isNaN(anio)) {
    return NextResponse.json({ error: "Año inválido" }, { status: 400 });
  }

  try {
    const ordenes = await listOTDeAnio(anio);
    const responsables = await responsablesActivosPorFolio(ordenes.map((o) => o.folio));
    return NextResponse.json({
      ordenes: ordenes.map((o) => ({ ...o, responsables: responsables[o.folio] ?? [] })),
    });
  } catch (err) {
    console.error("[erp/ot GET]", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
