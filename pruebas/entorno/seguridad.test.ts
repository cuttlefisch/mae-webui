// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que hace seguro el entorno de desarrollo, comprobado desde fuera contra el demonio en marcha:
// solo escucha en el bucle local (también el escucha de /ws), solo habla TLS con certificado de
// cliente, y las claves privadas no las lee nadie más.
//
// Que no escuche fuera del bucle local se mira de dos maneras: lo que Docker dice que publica
// (docker inspect: solo 127.0.0.1) y, desde fuera, una sonda en claro a cada dirección de la máquina
// (pruebas/comun/sonda-en-claro.ts), que tiene que ver la conexión rechazada o cortada sin un byte.
// Docker sin privilegios escucha en 0.0.0.0 aunque publique solo 127.0.0.1, y corta lo que le llega
// por otra dirección: por eso «aceptó la conexión» no basta para fallar, y «no se sabe» tampoco para
// pasar. Cada fallo dice qué vio cada intento y quién escucha en el puerto (ss -ltnp).
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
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
import {
  explicar,
  quienEscucha,
  sondearEnClaro,
  tiempoMaximo,
  type Alcance,
  type Resultado,
} from "../comun/sonda-en-claro.ts";

const externas = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && !i.internal && i.family === "IPv4")
    .map((i) => i?.address ?? "");

/** La sonda en claro a `host`:`puerto`, que tiene que dar `esperado`; si no, lo explica. */
async function exigir(host: string, puerto: number, esperado: Alcance): Promise<Resultado> {
  const r = await sondearEnClaro(host, puerto);
  expect(r.alcance, r.alcance === esperado ? "" : explicar(host, puerto, r)).toBe(esperado);
  return r;
}

/** Lo que tarda como mucho una prueba con una sonda al bucle local y una a cada dirección externa. */
const plazo = () => tiempoMaximo(externas().length + 1);

describe("seguridad del entorno de desarrollo", () => {
  it(
    "el demonio no escucha en ninguna dirección que no sea del bucle local",
    async () => {
      expect(externas().length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(
        0,
      );
      // La sonda ve al demonio cuando se le llega: en el bucle local, contesta.
      await exigir("127.0.0.1", puertoDemonio(), "sí");
      for (const ip of externas()) await exigir(ip, puertoDemonio(), "no");
    },
    plazo(),
  );

  it(
    "el escucha de /ws tampoco (y en el bucle local, sí está)",
    async () => {
      expect(externas().length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(
        0,
      );
      await exigir("127.0.0.1", puertoWs(), "sí");
      for (const ip of externas()) await exigir(ip, puertoWs(), "no");
    },
    plazo(),
  );

  it("Docker publica los dos puertos del demonio solo en 127.0.0.1", () => {
    const contenedor = process.env["MAE_WEB_CONTENEDOR_DEMONIO"];
    expect(contenedor, "lo pone scripts/entorno.sh pruebas").toBeTruthy();
    const salida = execFileSync(
      "docker",
      ["inspect", "-f", "{{json .NetworkSettings.Ports}}", contenedor ?? ""],
      { encoding: "utf8", timeout: 30_000 },
    );
    const puertos: unknown = JSON.parse(salida);
    const esperado = {
      "9473/tcp": [{ HostIp: "127.0.0.1", HostPort: String(puertoDemonio()) }],
      "9475/tcp": [{ HostIp: "127.0.0.1", HostPort: String(puertoWs()) }],
    };
    // Ni 0.0.0.0, ni [::], ni otro puerto publicado.
    const mensaje = () =>
      [
        `docker inspect: ${salida.trim()}`,
        `quién escucha en :${String(puertoDemonio())} (ss -ltnp):`,
        quienEscucha(puertoDemonio()),
        `quién escucha en :${String(puertoWs())} (ss -ltnp):`,
        quienEscucha(puertoWs()),
      ].join("\n");
    expect(puertos, JSON.stringify(puertos) === JSON.stringify(esperado) ? "" : mensaje()).toEqual(
      esperado,
    );
  });

  it(
    "sin TLS, el demonio no contesta al ping: solo una alerta TLS",
    async () => {
      const r = await exigir("127.0.0.1", puertoDemonio(), "sí");
      expect(r.recibido.toString("latin1")).not.toMatch(/pong/);
      // Un registro TLS de alerta (tipo 21), medido: 15 03 03 00 02 02 32.
      expect(r.recibido[0], r.recibido.toString("hex")).toBe(0x15);
    },
    plazo(),
  );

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
