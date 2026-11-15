// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que hace seguro el entorno de desarrollo, comprobado desde fuera contra el demonio en marcha:
// solo escucha en el bucle local (también el escucha de /ws), solo habla TLS con certificado de
// cliente, y las claves privadas no las lee nadie más.
import { statSync } from "node:fs";
import { connect as tcp } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { describe, expect, it } from "vitest";
import { enmarcar } from "../../src/demonio/marcos.ts";
import {
  DIR_ENTORNO,
  DIR_IDENTIDADES,
  DIR_TLS_WS,
  IDENTIDADES,
  puertoDemonio,
  puertoWs,
} from "../../desarrollo/entorno.ts";

/** Lo que devuelve el demonio en `ms` milisegundos a un `$/ping` sin TLS, o el error. */
function pingEnClaro(host: string, puerto = puertoDemonio(), ms = 1500): Promise<string> {
  return new Promise((resolver) => {
    const s = tcp({ host, port: puerto });
    let recibido = "";
    const fin = (r: string) => {
      s.destroy();
      resolver(r);
    };
    s.on("connect", () => s.write(enmarcar({ jsonrpc: "2.0", id: 1, method: "$/ping" })));
    s.on("data", (b: Buffer) => (recibido += b.toString("latin1")));
    s.on("error", (e: NodeJS.ErrnoException) => {
      fin(`error ${e.code ?? e.message}`);
    });
    s.on("close", () => {
      fin(recibido);
    });
    setTimeout(() => {
      fin(recibido);
    }, ms);
  });
}

const externas = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && !i.internal && i.family === "IPv4")
    .map((i) => i?.address ?? "");

describe("seguridad del entorno de desarrollo", () => {
  it("el demonio no escucha en ninguna dirección que no sea del bucle local", async () => {
    expect(externas().length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(0);
    for (const ip of externas()) expect(await pingEnClaro(ip)).toMatch(/^error /);
  });

  it("el escucha de /ws tampoco (y en el bucle local, sí está)", async () => {
    expect(externas().length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(0);
    for (const ip of externas()) expect(await pingEnClaro(ip, puertoWs())).toMatch(/^error /);
    expect(await pingEnClaro("127.0.0.1", puertoWs())).not.toMatch(/^error ECONNREFUSED/);
  });

  it("sin TLS, el demonio no contesta", async () => {
    const r = await pingEnClaro("127.0.0.1");
    expect(r).not.toMatch(/pong/);
    expect(r).not.toMatch(/^error ECONNREFUSED/);
  });

  it("con TLS pero sin certificado de cliente, el demonio corta (modo key con mTLS)", async () => {
    const resultado = await new Promise<string>((resolver) => {
      const s = tlsConnect({
        host: "127.0.0.1",
        port: puertoDemonio(),
        servername: "mae-daemon",
        rejectUnauthorized: false,
        minVersion: "TLSv1.3",
      });
      let recibido = "";
      s.on("secureConnect", () => s.write(enmarcar({ jsonrpc: "2.0", id: 1, method: "$/ping" })));
      s.on("data", (b: Buffer) => (recibido += b.toString("latin1")));
      s.on("error", (e: NodeJS.ErrnoException) => {
        resolver(`error ${e.code ?? e.message}`);
      });
      s.on("close", () => {
        resolver(recibido);
      });
    });
    expect(resultado).toMatch(/^error ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED|^error .*ALERT/);
  });

  it("las claves privadas solo las lee quien las creó", () => {
    expect(statSync(DIR_ENTORNO).mode & 0o777).toBe(0o700);
    expect(statSync(DIR_IDENTIDADES).mode & 0o777).toBe(0o700);
    for (const e of IDENTIDADES) {
      expect(statSync(join(DIR_IDENTIDADES, `${e}.key`)).mode & 0o777, e).toBe(0o600);
    }
    expect(statSync(DIR_TLS_WS).mode & 0o777).toBe(0o700);
    expect(statSync(join(DIR_TLS_WS, "ws.key")).mode & 0o777).toBe(0o600);
  });
});
