import { describe, it, expect } from "vitest";
import { anioEnMexico } from "@/src/lib/anio-mexico";

describe("anioEnMexico", () => {
  it("el 31 de diciembre a las 23:30 en México sigue siendo ese año, aunque en UTC ya sea el siguiente", () => {
    const nochevieja = new Date("2026-12-31T23:30:00-06:00");
    expect(nochevieja.getUTCFullYear()).toBe(2027);
    expect(anioEnMexico(nochevieja)).toBe(2026);
  });

  it("desde las 18:00 del 31 en México el servidor (UTC) ya cambió de año; México no", () => {
    expect(anioEnMexico(new Date("2026-12-31T18:00:00-06:00"))).toBe(2026);
    expect(anioEnMexico(new Date("2026-12-31T17:59:59-06:00"))).toBe(2026);
  });

  it("a la medianoche del 1 de enero en México ya es el año nuevo", () => {
    expect(anioEnMexico(new Date("2027-01-01T00:00:00-06:00"))).toBe(2027);
    expect(anioEnMexico(new Date("2026-12-31T23:59:59-06:00"))).toBe(2026);
  });

  it("sin argumento usa el reloj de ahora", () => {
    const antes = anioEnMexico(new Date());
    expect([antes, antes + 1]).toContain(anioEnMexico());
  });
});
