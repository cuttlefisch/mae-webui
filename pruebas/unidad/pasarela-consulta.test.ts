// SPDX-License-Identifier: GPL-3.0-or-later
// kb/query.* por la pasarela del servidor de Vite (desarrollo/pasarela-c.ts, POST /mae/kb/query →
// POST / del escucha HTTPS del demonio), contra un demonio de mentira con su certificado: lo que
// pasa (el cuerpo, Authorization y Origin) y lo que no (cookies, otro Host, sin Origin, otro tipo, un
// cuerpo de más), y solo con el certificado fijado. Lo demás de la pasarela: pasarela-c.test.ts.
import { once } from "node:events";
import { request as pedirHttp, type IncomingMessage } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  arrancarPasarela,
  MAX_CUERPO_CONSULTA,
  RUTA_CONSULTA,
  RUTAS_IDENTIDAD,
} from "../../desarrollo/pasarela-c.ts";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";
import { tokenDePrueba } from "../comun/token-de-prueba.ts";

const TOKEN = tokenDePrueba("x", "firma");
const TLS = crearCertificadoTls();
const OTRO_TLS = crearCertificadoTls();

interface Visto {
  metodo: string | undefined;
  ruta: string | undefined;
  cabeceras: IncomingMessage["headers"];
  cuerpo: string;
}

let demonio: Server;
let puertoDemonio = 0;
const vistos: Visto[] = [];

beforeAll(async () => {
  demonio = createServer({ key: TLS.clave, cert: TLS.certificado }, (req, res) => {
    const trozos: Buffer[] = [];
    req.on("data", (t: Buffer) => trozos.push(t));
    req.on("end", () => {
      const cuerpo = Buffer.concat(trozos).toString("utf8");
      vistos.push({ metodo: req.method, ruta: req.url, cabeceras: req.headers, cuerpo });
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
        res.end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "x=1" });
      res.end(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { eco: JSON.parse(cuerpo) as unknown } }),
      );
    });
  });
  demonio.listen(0, "127.0.0.1");
  await once(demonio, "listening");
  puertoDemonio = (demonio.address() as AddressInfo).port;
});

afterAll(() => {
  demonio.closeAllConnections();
  demonio.close();
});

const cerrar: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cerrar.splice(0)) await f();
  vistos.length = 0;
});

async function pasarela(ca = TLS.certificado) {
  const p = await arrancarPasarela({ destino: () => ({ puerto: puertoDemonio, ca }) });
  cerrar.push(() => p.cerrar());
  return p;
}

function pedir(
  puerto: number,
  metodo: string,
  cabeceras: Record<string, string>,
  cuerpo = "",
  ruta = RUTA_CONSULTA,
): Promise<{ estado: number; cabeceras: IncomingMessage["headers"]; cuerpo: string }> {
  return new Promise((bien, mal) => {
    const r = pedirHttp(
      {
        host: "127.0.0.1",
        port: puerto,
        method: metodo,
        path: ruta,
        headers: cabeceras,
        agent: false,
      },
      (res) => {
        const trozos: Buffer[] = [];
        res.on("data", (t: Buffer) => trozos.push(t));
        res.on("end", () => {
          bien({
            estado: res.statusCode ?? 0,
            cabeceras: res.headers,
            cuerpo: Buffer.concat(trozos).toString(),
          });
        });
      },
    );
    // Un cuerpo que la pasarela corta antes de leerlo entero: el error de escribir no es la prueba.
    r.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EPIPE" || e.code === "ECONNRESET") return;
      mal(e);
    });
    r.end(cuerpo);
  });
}

const PREGUNTA = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} });

describe("kb/query.* por la pasarela", () => {
  it("llega al demonio como POST /, con el cuerpo, Authorization y Origin tal cual, sin cookies; la respuesta vuelve sin las suyas", async () => {
    const p = await pasarela();
    const r = await pedir(
      p.puerto,
      "POST",
      {
        Host: `127.0.0.1:${String(p.puerto)}`,
        Origin: "http://127.0.0.1:5179",
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
        Cookie: "authentik_session=de-otro",
      },
      PREGUNTA,
    );
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { eco: JSON.parse(PREGUNTA) as unknown },
    });
    expect(r.cabeceras["set-cookie"]).toBeUndefined();
    expect(r.cabeceras["cache-control"]).toBe("no-store");
    expect(vistos).toHaveLength(1);
    const v = vistos[0] as Visto;
    expect([v.metodo, v.ruta, v.cuerpo]).toEqual(["POST", "/", PREGUNTA]);
    expect(v.cabeceras.authorization).toBe(`Bearer ${TOKEN}`);
    expect(v.cabeceras.origin).toBe("http://127.0.0.1:5179");
    expect(v.cabeceras.cookie).toBeUndefined();
    expect(v.cabeceras.host).toBe(`127.0.0.1:${String(puertoDemonio)}`);
  });

  it("una negativa del demonio llega tal cual (401 y WWW-Authenticate)", async () => {
    const p = await pasarela();
    const r = await pedir(
      p.puerto,
      "POST",
      {
        Host: `127.0.0.1:${String(p.puerto)}`,
        Origin: "http://127.0.0.1:5179",
        "Content-Type": "application/json",
      },
      PREGUNTA,
    );
    expect(r.estado).toBe(401);
    expect(r.cabeceras["www-authenticate"]).toBe("Bearer");
  });

  it("sin Origin, con otro Host, con otro método o con otro tipo, no llega al demonio", async () => {
    const p = await pasarela();
    const bien = {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: "http://127.0.0.1:5179",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    };
    const sinOrigen: Record<string, string> = { ...bien };
    delete sinOrigen["Origin"];
    expect((await pedir(p.puerto, "POST", sinOrigen, PREGUNTA)).estado).toBe(403);
    expect(
      (await pedir(p.puerto, "POST", { ...bien, Host: "otro.example" }, PREGUNTA)).estado,
    ).toBe(403);
    expect((await pedir(p.puerto, "GET", bien)).estado).toBe(405);
    expect(
      (await pedir(p.puerto, "POST", { ...bien, "Content-Type": "text/plain" }, PREGUNTA)).estado,
    ).toBe(415);
    expect(vistos).toEqual([]);
  });

  it("un cuerpo de más del tope no llega al demonio; uno justo en el tope, sí", async () => {
    const p = await pasarela();
    const cab = {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: "http://127.0.0.1:5179",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    };
    const relleno = (n: number) => {
      const base = '{"jsonrpc":"2.0","id":1,"method":"kb/query.my_kbs","params":{"x":"';
      return `${base}${"a".repeat(n - base.length - 3)}"}}`;
    };
    expect(relleno(MAX_CUERPO_CONSULTA)).toHaveLength(MAX_CUERPO_CONSULTA);
    const r = await pedir(p.puerto, "POST", cab, relleno(MAX_CUERPO_CONSULTA + 1));
    expect(r.estado).toBe(413);
    expect(vistos).toEqual([]);
    expect((await pedir(p.puerto, "POST", cab, relleno(MAX_CUERPO_CONSULTA))).estado).toBe(200);
    expect(vistos).toHaveLength(1);
  });

  it("solo con el certificado fijado: un demonio con otro no recibe nada (ni el token)", async () => {
    const p = await pasarela(OTRO_TLS.certificado);
    const r = await pedir(
      p.puerto,
      "POST",
      {
        Host: `127.0.0.1:${String(p.puerto)}`,
        Origin: "http://127.0.0.1:5179",
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      PREGUNTA,
    );
    expect(r.estado).toBe(502);
    expect(vistos).toEqual([]);
  });
});

describe("la vinculación (/mae/identity/*) por la pasarela", () => {
  it("cada ruta llega al demonio como la suya del escucha (POST /identity/challenge, /identity/bind), con el cuerpo, Authorization y Origin; sin Origin u otro Host, no llega", async () => {
    const p = await pasarela();
    const bien = {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: "http://127.0.0.1:5179",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    };
    const cuerpo = JSON.stringify({ fingerprint: "SHA256:x" });
    for (const [ruta, arriba] of [
      ["/mae/identity/challenge", "/identity/challenge"],
      ["/mae/identity/bind", "/identity/bind"],
    ] as const) {
      vistos.length = 0;
      expect(RUTAS_IDENTIDAD.get(ruta)).toBe(arriba);
      expect((await pedir(p.puerto, "POST", bien, cuerpo, ruta)).estado).toBe(200);
      expect(vistos.map((v) => [v.metodo, v.ruta, v.cuerpo, v.cabeceras.authorization])).toEqual([
        ["POST", arriba, cuerpo, `Bearer ${TOKEN}`],
      ]);
      vistos.length = 0;
      const sinOrigen: Record<string, string> = { ...bien };
      delete sinOrigen["Origin"];
      expect((await pedir(p.puerto, "POST", sinOrigen, cuerpo, ruta)).estado).toBe(403);
      expect(
        (await pedir(p.puerto, "POST", { ...bien, Host: "otro.example" }, cuerpo, ruta)).estado,
      ).toBe(403);
      expect(vistos).toEqual([]);
    }
    // Otra ruta de /mae/identity (o con el nombre de algo del prototipo) no es de la pasarela.
    for (const ruta of [
      "/mae/identity/unbind",
      "/mae/identity/__proto__",
      "/mae/identity/toString",
    ]) {
      expect((await pedir(p.puerto, "POST", bien, cuerpo, ruta)).estado).toBe(404);
    }
    expect(vistos).toEqual([]);
  });
});
