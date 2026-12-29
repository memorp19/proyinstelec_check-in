import { describe, it, expect } from "vitest";
import { OC_GUION, esOcGuion, faltaNumeroDeOc } from "@/src/lib/oc-guion";

describe("esOcGuion", () => {
  it("reconoce el «-», con o sin espacios", () => {
    expect(OC_GUION).toBe("-");
    expect(esOcGuion("-")).toBe(true);
    expect(esOcGuion(" - ")).toBe(true);
  });

  it("no confunde una OC real ni una vacía con el «-»", () => {
    for (const oc of ["4501122596", "SIN OC · aprobada 01-12-2026", "--", "4501-22", "", null, undefined]) {
      expect(esOcGuion(oc)).toBe(false);
    }
  });
});

// Es la condición del botón «Registrar OC» de una ASIGNADA.
describe("faltaNumeroDeOc", () => {
  it("vacía, nula o «-»: falta el número y se puede registrar", () => {
    for (const oc of [null, undefined, "", "   ", "-", " - "]) {
      expect(faltaNumeroDeOc(oc)).toBe(true);
    }
  });

  it("con un número real ya no falta", () => {
    for (const oc of ["4501122596", "82043", "SIN OC · aprobada 01-12-2026"]) {
      expect(faltaNumeroDeOc(oc)).toBe(false);
    }
  });
});
