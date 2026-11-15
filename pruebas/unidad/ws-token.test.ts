// SPDX-License-Identifier: GPL-3.0-or-later
// El tiempo de vida de los tokens del entorno (desarrollo/ws.ts): de 1 s a 24 h (TTL_MAXIMO_S), en
// cada unidad que lee `mae-daemon token mint`, a los dos lados del tope. Lo mismo por la orden que
// usa scripts/entorno.sh token (node desarrollo/ws.ts token): se niega antes de llamar al demonio.
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { token, TTL_MAXIMO_S, ttlValido } from "../../desarrollo/ws.ts";

const script = new URL("../../desarrollo/ws.ts", import.meta.url).pathname;
// Un contenedor con forma de identificador de Docker, que no existe: si se llegara a llamar a
// `docker exec`, fallaría con otro mensaje.
const CONTENEDOR = "0123456789ab";

describe("el tiempo de vida de un token", () => {
  it("24 horas como mucho", () => {
    expect(TTL_MAXIMO_S).toBe(86_400);
  });

  it.each(["1", "1s", "900", "15m", "1h", "86400", "86400s", "1440m", "24h", "1d"])(
    "%s vale",
    (ttl) => {
      expect(ttlValido(ttl)).toBe(true);
    },
  );

  it.each([
    "86401",
    "86401s",
    "1441m",
    "25h",
    "2d",
    "999999d",
    "0",
    "0s",
    "01h",
    "",
    "1w",
    "1h ",
    "-1",
    "1.5h",
    "1H",
  ])("«%s» no vale", (ttl) => {
    expect(ttlValido(ttl)).toBe(false);
  });
});

describe("token() y la orden de scripts/entorno.sh token", () => {
  const antes = process.env["MAE_WEB_CONTENEDOR_DEMONIO"];
  afterEach(() => {
    if (antes === undefined) delete process.env["MAE_WEB_CONTENEDOR_DEMONIO"];
    else process.env["MAE_WEB_CONTENEDOR_DEMONIO"] = antes;
  });

  it("token() niega un tiempo de vida de más antes de llamar al demonio", async () => {
    process.env["MAE_WEB_CONTENEDOR_DEMONIO"] = CONTENEDOR;
    await expect(token("editor-a", "25h")).rejects.toThrow(/tiempo de vida no válido/);
    await expect(token("editor-a", "86401")).rejects.toThrow(/tiempo de vida no válido/);
  });

  it("la orden sale con error y no escribe nada", () => {
    const r = spawnSync(process.execPath, [script, "token", "editor-a", "25h"], {
      env: { ...process.env, MAE_WEB_CONTENEDOR_DEMONIO: CONTENEDOR },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/tiempo de vida no válido \(de 1 s a 24 h\): 25h/);
  }, 30_000);
});
