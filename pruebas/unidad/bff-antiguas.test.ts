// SPDX-License-Identifier: GPL-3.0-or-later
// En el servidor, una dirección del sitio de antes es una 301 al lector, la misma para lo que
// existe y lo que no, sin preguntar al demonio; sin la configuración, nada cambia.
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { crearServidor, type OpcionesServidor } from "../../src/servicio/bff/servidor.ts";
import { CONFIG, Proveedor } from "../comun/proveedor-oidc.ts";

const SECRETO = "un-secreto-de-prueba-bastante-largo";
const ORIGEN = "https://servidor.example";
const KB = "0eecc885-b0f2-49e0-982d-e3918374cded";
const ID = "5e1ec70a-0000-4000-8000-0000000018a2";

let demonio: Server | undefined;
let servidor: Server | undefined;
let puerto = 0;
/** Lo que llegó al demonio: una redirección no le pregunta nada. */
let llegadas: string[] = [];

async function montar(antiguas?: OpcionesServidor["antiguas"]): Promise<void> {
  llegadas = [];
  const p = new Proveedor();
  p.secreto = SECRETO;
  p.vuelta = `${ORIGEN}/_/vuelta`;
  demonio = createServer((req, res) => {
    llegadas.push(req.url ?? "");
    res.writeHead(404, { "Content-Length": "0" });
    res.end();
  });
  await new Promise<void>((ok) => demonio?.listen(0, "127.0.0.1", ok));
  const pd = (demonio.address() as AddressInfo).port;
  servidor = crearServidor({
    demonio: new URL(`http://127.0.0.1:${String(pd)}`),
    origen: ORIGEN,
    sesiones: {
      oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO },
      dependencias: { pedir: p.pedir, ahora: () => p.ahora },
    },
    ...(antiguas === undefined ? {} : { antiguas }),
  }).servidor;
  await new Promise<void>((ok) => servidor?.listen(0, "127.0.0.1", ok));
  puerto = (servidor.address() as AddressInfo).port;
}

afterEach(async () => {
  await new Promise((ok) => servidor?.close(ok));
  await new Promise((ok) => demonio?.close(ok));
});

function pedir(ruta: string, metodo = "GET"): Promise<{ estado: number; h: IncomingHttpHeaders }> {
  return new Promise((ok, mal) => {
    const q = request(
      { host: "127.0.0.1", port: puerto, path: ruta, method: metodo, agent: false },
      (res) => {
        res.resume();
        res.on("end", () => {
          ok({ estado: res.statusCode ?? 0, h: res.headers });
        });
      },
    );
    q.on("error", mal);
    q.end();
  });
}

describe("con la KB por omisión", () => {
  it("/<id> y /<kb>/<id>: 301 al lector, sin cookie que la cambie, y el demonio no se entera", async () => {
    await montar({ porOmision: KB, kbs: [] });
    for (const [ruta, destino] of [
      [`/${ID}`, `/kb/${KB}/${ID}`],
      [`/${KB}/${ID}`, `/kb/${KB}/${ID}`],
      ["/tags/ejemplo", `/kb/${KB}/tags/ejemplo`],
    ] as const) {
      const r = await pedir(ruta);
      expect([r.estado, r.h.location], ruta).toEqual([301, destino]);
      expect(r.h["cache-control"]).toBe("public, max-age=86400");
      expect(r.h["x-content-type-options"]).toBe("nosniff");
      expect(r.h["referrer-policy"]).toBe("no-referrer");
      expect(r.h["set-cookie"]).toBeUndefined();
      expect(r.h.vary).toBeUndefined();
    }
    expect((await pedir(`/${ID}`, "HEAD")).estado).toBe(301);
    // Otro método no es una dirección de antes: sigue a lo de siempre.
    expect((await pedir(`/${ID}`, "POST")).estado).not.toBe(301);
    expect(llegadas).toEqual([]);
  });

  it("un salto de línea codificado en la ruta no es una 301 ni pone cabecera alguna", async () => {
    await montar({ porOmision: KB, kbs: [] });
    for (const ruta of ["/a%0d%0aSet-Cookie:%20x=1", "/a%0d%0aLocation:%20https://evil.example"]) {
      const r = await pedir(ruta);
      expect(r.estado, ruta).not.toBe(301);
      expect(r.h["set-cookie"] ?? [], ruta).not.toContainEqual(expect.stringContaining("x=1"));
      expect(r.h.location ?? "", ruta).not.toContain("evil.example");
    }
    // Una codificada que sí redirige: la Location, codificada y bajo /kb/.
    const r = await pedir("/%2F%2Fevil.example");
    expect([r.estado, r.h.location]).toEqual([301, `/kb/${KB}/%2F%2Fevil.example`]);
  });

  it("las rutas propias no cambian: / sigue llevando a entrar, /kb/… al lector", async () => {
    await montar({ porOmision: KB, kbs: [] });
    const raiz = await pedir("/");
    expect([raiz.estado, raiz.h.location]).toEqual([302, "/_/entrar"]);
    expect((await pedir(`/kb/${KB}/${ID}`)).estado).not.toBe(301);
    expect((await pedir("/_/entrar")).estado).not.toBe(301);
  });
});

it("sin configurarlo, /<id> es lo de siempre (no una 301)", async () => {
  await montar();
  expect((await pedir(`/${ID}`)).estado).not.toBe(301);
  expect((await pedir(`/${KB}/${ID}`)).estado).not.toBe(301);
});
