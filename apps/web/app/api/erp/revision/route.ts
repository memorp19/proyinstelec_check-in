import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/src/auth";
import { anioEnMexico } from "@/src/lib/anio-mexico";
import { exigirPermiso } from "@/src/lib/permisos";
import { buscarCotizaciones } from "@/src/lib/cotizaciones";

/** Bandeja de revisión: cotizaciones en REVISION del año (permiso cotizaciones.aprobar). */
export async function GET(req: NextRequest) {
  const session = await auth();
  const rechazo = exigirPermiso(session?.user, "cotizaciones.aprobar");
  if (rechazo) return NextResponse.json({ error: rechazo.error }, { status: rechazo.status });

  // La pantalla no manda el año: sale de aquí. Con el del servidor (UTC), la
  // bandeja se abriría en el año nuevo, vacía, desde las 18:00 del 31 de
  // diciembre en México.
  const anio = parseInt(
    req.nextUrl.searchParams.get("anio") ?? String(anioEnMexico()),
    10,
  );

  try {
    const enRevision = await buscarCotizaciones({ anio, estatus: "REVISION" });
    return NextResponse.json({ cotizaciones: enRevision });
  } catch (err) {
    console.error("[erp/revision GET]", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
