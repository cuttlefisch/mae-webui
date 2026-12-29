// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que hace seguro el entorno de desarrollo, comprobado desde fuera contra el demonio en marcha:
// solo escucha en el bucle local (también el escucha de /ws), solo habla TLS con certificado de
// cliente, y las claves privadas no las lee nadie más.
//
// Que no escuche fuera del bucle local se mira de dos maneras: lo que Docker dice que publica
// (docker inspect: solo 127.0.0.1) y, desde fuera, una sonda en claro a cada dirección de la máquina
// (pruebas/comun/sonda-en-claro.ts), que tiene que ver la conexión rechazada o cortada sin un byte.
// Docker sin privilegios escucha en 0.0.0.0 aunque publique solo 127.0.0.1: lo que le llega por otra
// dirección lo corta (rootlesskit 2) o lo deja callado sin reenviarlo (rootlesskit 3). Por eso
// «aceptó la conexión» no basta para fallar, y el silencio solo cuenta como «nadie contesta» con su
// testigo: el demonio contestando por el bucle local al primer intento, justo después
// (conTestigo). Cada fallo dice qué vio cada intento, el testigo, y quién escucha en el puerto.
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
  conTestigo,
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

/**
 * Que por `ip` no conteste nadie en `puerto`: su sonda y su testigo por el bucle local, justo después
 * (la sonda al bucle local de antes dice que el demonio estaba; el testigo, que sigue estando y
 * contesta en seguida mientras por fuera calla). Si no, lo explica con los dos.
 */
async function nadieFuera(ip: string, puerto: number): Promise<void> {
  const fuera = await sondearEnClaro(ip, puerto);
  const testigo = await sondearEnClaro("127.0.0.1", puerto);
  const a = conTestigo(fuera, testigo);
  expect(
    a,
    a === "no"
      ? ""
      : [explicar(ip, puerto, fuera), "testigo:", explicar("127.0.0.1", puerto, testigo)].join(
          "\n",
        ),
  ).toBe("no");
}

/**
 * Lo que tarda como mucho una prueba: la sonda al bucle local, y las de fuera a la vez (cada una con
 * su testigo después).
 */
const plazo = () => tiempoMaximo(3);

describe("seguridad del entorno de desarrollo", () => {
  it(
    "el demonio no escucha en ninguna dirección que no sea del bucle local",
    async () => {
      expect(externas().length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(
        0,
      );
      // La sonda ve al demonio cuando se le llega: en el bucle local, contesta.
      await exigir("127.0.0.1", puertoDemonio(), "sí");
      await Promise.all(externas().map((ip) => nadieFuera(ip, puertoDemonio())));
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
      await Promise.all(externas().map((ip) => nadieFuera(ip, puertoWs())));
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
