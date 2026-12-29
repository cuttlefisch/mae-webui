// SPDX-License-Identifier: GPL-3.0-or-later
// El arranque en producción (src/servicio/bff/principal.ts), como proceso: con qué código sale y qué
// escribe. La configuración mala, 2; SIGTERM (una o dos veces), 0; el puerto ocupado, 1. Salir con 1 al
// acabar el plazo de parada (15 s) lo prueba bff-parada.test.ts con relojes de mentira. Sin red: el
// proveedor y el demonio no se tocan.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const PRINCIPAL = join(import.meta.dirname, "..", "..", "src", "servicio", "bff", "principal.ts");
// Al azar en cada pasada (32 caracteres de base64url, visibles): un literal con forma de secreto
// lo marca gitleaks.
const SECRETO = randomBytes(24).toString("base64url");

let dir: string;
let ocupado: Server | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mae-web-principal-"));
  writeFileSync(join(dir, "secreto"), `${SECRETO}\n`);
});
afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  if (ocupado !== null) await new Promise((ok) => ocupado?.close(ok));
  ocupado = null;
});

/** Un puerto libre en 127.0.0.1 (y, con `guardar`, ocupado por esta prueba). */
async function puerto(guardar = false): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const p = (s.address() as { port: number }).port;
  if (guardar) ocupado = s;
  else await new Promise((ok) => s.close(ok));
  return p;
}

const entorno = (p: number): Record<string, string> => ({
  MAE_WEB_ORIGEN: "https://servidor.example",
  MAE_WEB_OIDC_EMISOR: "https://idp.invalid/application/o/mae-web/",
  MAE_WEB_OIDC_CLIENTE: "mae-web",
  MAE_WEB_OIDC_SECRETO_FICHERO: join(dir, "secreto"),
  MAE_WEB_OIDC_AUDIENCIA: "https://demonio.invalid",
  MAE_WEB_DEMONIO: "https://demonio.invalid",
  MAE_WEB_ESCUCHA: "127.0.0.1",
  MAE_WEB_PUERTO: String(p),
});

interface Proceso {
  salida: () => string;
  errores: () => string;
  /** Espera a que la salida tenga `texto`. */
  hasta: (texto: string) => Promise<void>;
  senal: (s: NodeJS.Signals) => void;
  codigo: Promise<number | null>;
}

/** Arranca principal.ts con solo `env` (y PATH): nada del entorno de las pruebas. */
function arrancar(env: Record<string, string>): Proceso {
  const h = spawn(process.execPath, [PRINCIPAL], {
    env: { PATH: process.env["PATH"] ?? "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let salida = "";
  let errores = "";
  const esperas: { texto: string; ok: () => void }[] = [];
  h.stdout.on("data", (b: Buffer) => {
    salida += b.toString();
    for (const e of esperas) if (salida.includes(e.texto)) e.ok();
  });
  h.stderr.on("data", (b: Buffer) => (errores += b.toString()));
  const codigo = new Promise<number | null>((ok) => {
    h.once("exit", (c) => {
      ok(c);
    });
  });
  return {
    salida: () => salida,
    errores: () => errores,
    hasta: (texto) =>
      new Promise((ok) => {
        if (salida.includes(texto)) ok();
        else esperas.push({ texto, ok });
      }),
    senal: (s) => h.kill(s),
    codigo,
  };
}

it("sin configuración: sale con 2 y nombra lo que falta", async () => {
  const p = arrancar({});
  expect(await p.codigo).toBe(2);
  expect(p.errores()).toContain("MAE_WEB_ORIGEN: falta");
  expect(p.errores()).toContain("MAE_WEB_OIDC_SECRETO_FICHERO: falta");
});

it("con SIGTERM: deja de aceptar, cierra y sale con 0; el secreto no sale en ninguna línea", async () => {
  const n = await puerto();
  const p = arrancar(entorno(n));
  await p.hasta(`servidor: http://127.0.0.1:${String(n)} para https://servidor.example`);
  // En producción, el registro de actividad, sin pedirlo.
  await p.hasta("; registro de actividad sí; interno no\n");
  p.senal("SIGTERM");
  expect(await p.codigo).toBe(0);
  expect(p.salida()).toContain("servidor: SIGTERM: se deja de aceptar y se cierra");
  expect(p.salida()).toContain("servidor: cerrado");
  expect(p.salida() + p.errores()).not.toContain(SECRETO.slice(0, 12));
});

it("dos SIGTERM seguidos: un solo cierre, y sale con 0", async () => {
  const n = await puerto();
  const p = arrancar(entorno(n));
  await p.hasta("servidor: http://");
  p.senal("SIGTERM");
  p.senal("SIGTERM");
  expect(await p.codigo).toBe(0);
  expect(p.salida().match(/SIGTERM: se deja de aceptar/g)).toHaveLength(1);
});

it("con el puerto ocupado: sale con 1 y lo dice", async () => {
  const n = await puerto(true);
  const p = arrancar(entorno(n));
  expect(await p.codigo).toBe(1);
  expect(p.errores()).toContain("servidor: no se puede escuchar: EADDRINUSE");
});

/** Un GET a 127.0.0.1:puerto: el código y el cuerpo. */
async function get(puerto: number, ruta: string): Promise<{ estado: number; cuerpo: string }> {
  const r = await fetch(`http://127.0.0.1:${String(puerto)}${ruta}`, { redirect: "manual" });
  return { estado: r.status, cuerpo: await r.text() };
}

it("con MAE_WEB_INTERNO_PUERTO: la salud y las métricas allí, y no en el público", async () => {
  const n = await puerto();
  const i = await puerto();
  const p = arrancar({ ...entorno(n), MAE_WEB_INTERNO_PUERTO: String(i) });
  await p.hasta(`; interno http://127.0.0.1:${String(i)} (métricas sin token)\n`);
  expect((await get(i, "/salud/vivo")).estado).toBe(200);
  // El demonio (demonio.invalid) no contesta: no está listo, y las métricas lo dicen.
  expect((await get(i, "/salud/listo")).estado).toBe(503);
  const m = await get(i, "/metricas");
  expect(m.estado).toBe(200);
  expect(m.cuerpo).toContain("mae_web_demonio_listo 0\n");
  expect((await get(n, "/metricas")).cuerpo).not.toContain("mae_web_");
  p.senal("SIGTERM");
  expect(await p.codigo).toBe(0);
});

it("con el puerto interno ocupado: sale con 1 y lo dice", async () => {
  const n = await puerto();
  const i = await puerto(true);
  const p = arrancar({ ...entorno(n), MAE_WEB_INTERNO_PUERTO: String(i) });
  expect(await p.codigo).toBe(1);
  expect(p.errores()).toContain("servidor: no se puede escuchar (interno): EADDRINUSE");
});

it("con MAE_WEB_METRICAS_TOKEN_FICHERO: /metricas pide el token; la salud, no", async () => {
  const n = await puerto();
  const i = await puerto();
  const token = randomBytes(24).toString("base64url");
  writeFileSync(join(dir, "metricas"), `${token}\n`);
  const p = arrancar({
    ...entorno(n),
    MAE_WEB_INTERNO_PUERTO: String(i),
    MAE_WEB_METRICAS_TOKEN_FICHERO: join(dir, "metricas"),
  });
  await p.hasta("(métricas con token)\n");
  expect((await get(i, "/metricas")).estado).toBe(401);
  const r = await fetch(`http://127.0.0.1:${String(i)}/metricas`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("mae_web_info");
  expect((await get(i, "/salud/vivo")).estado).toBe(200);
  expect(p.salida() + p.errores()).not.toContain(token.slice(0, 12));
  p.senal("SIGTERM");
  expect(await p.codigo).toBe(0);
});
