// SPDX-License-Identifier: GPL-3.0-or-later
// El servicio de lectura, la capa de acceso. La prueba del acceso por KB: con dos KB, una sin acceso y llena de marcas, ninguna respuesta lleva una marca suya, y
// cada respuesta sobre ella es idéntica a la de una KB que no existe (estado, cabeceras y cuerpo).
// Además: las cabeceras de seguridad en toda respuesta, nada de scripts en lo servido, lo interpolado
// escapado y un cuerpo que no pasa la lista cerrada nunca servido.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EntradaIndice } from "../../src/lector/almacen.ts";
import { DestinoFicheros, ficheroDePagina } from "../../src/lector/destino-ficheros.ts";
import { AccesoFijo } from "../../src/servicio/acceso.ts";
import { crearServicio } from "../../src/servicio/servidor.ts";

const MARCA_B = "MARCA-DE-B";
// Las cabeceras que se exigen, escritas aquí y no leído del módulo: si no, quitar una cabecera del
// módulo la quitaría también de lo que se espera.
const ESPERADAS: Record<string, string> = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; " +
    "object-src 'none'; require-trusted-types-for 'script'; trusted-types mae-cuerpo",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "private, no-cache",
};
let raiz: string;
let base: string;
let cerrar: () => Promise<void>;

function entrada(id: string, titulo: string, extra: Partial<EntradaIndice> = {}): EntradaIndice {
  return {
    id,
    titulo,
    version: "1",
    compositor: "c",
    estado: "al-dia",
    diagnosticos: [],
    pagina: true,
    ...extra,
  };
}

function almacen(
  dir: string,
  paginas: Record<string, { titulo: string; html: string }>,
  extra: EntradaIndice[] = [],
) {
  const d = new DestinoFicheros(dir);
  for (const [id, p] of Object.entries(paginas)) d.escribirPagina(id, p.html);
  d.escribirIndice([...Object.entries(paginas).map(([id, p]) => entrada(id, p.titulo)), ...extra]);
}

interface Vista {
  estado: number;
  cabeceras: Record<string, string>;
  cuerpo: string;
}

async function pedir(ruta: string, metodo = "GET"): Promise<Vista> {
  const r = await fetch(base + ruta, { method: metodo, redirect: "manual" });
  const cabeceras: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (k !== "date") cabeceras[k] = v;
  });
  return { estado: r.status, cabeceras, cuerpo: await r.text() };
}

beforeAll(async () => {
  // Su base puede no existir aún (un árbol recién sacado, sin .cache): mkdtemp no la crea.
  const temporales = process.env["TMPDIR"] ?? ".cache";
  mkdirSync(temporales, { recursive: true });
  raiz = mkdtempSync(join(temporales, "servicio-"));
  const a = join(raiz, "a");
  const b = join(raiz, "b");
  mkdirSync(a);
  mkdirSync(b);
  almacen(
    a,
    {
      n01: { titulo: "Uno", html: '<p class="org-p">El cuerpo de <a href="/a/n02">dos</a>.</p>' },
      n02: { titulo: "Dos <script>alert(1)</script> \"y\" 'z'", html: "<p>dos</p>" },
      mala: { titulo: "Mala", html: "<p>x</p><script>alert(1)</script>" },
      entidad: { titulo: "Entidad", html: '<p><a href="&#x110000;">x</a></p>' },
    },
    [entrada("sin-pagina", "Sin página", { pagina: false })],
  );
  // Una KB con el índice roto y otra con entradas sin la forma: no tumban nada.
  const c = join(raiz, "c");
  const d = join(raiz, "d");
  mkdirSync(c);
  mkdirSync(d);
  writeFileSync(join(c, "indice.json"), "{ esto no es JSON");
  writeFileSync(join(d, "indice.json"), JSON.stringify([null, { id: 5 }, "x"]));
  almacen(b, {
    n01: { titulo: `Uno de ${MARCA_B}`, html: `<p>${MARCA_B}</p>` },
    [`solo-${MARCA_B}`]: { titulo: MARCA_B, html: `<p>${MARCA_B}</p>` },
  });
  // Un almacén que nadie configuró: el servicio no lo alcanza aunque esté en el mismo directorio.
  const servidor = crearServicio({
    autorizador: new AccesoFijo(
      new Map([
        ["a", a],
        ["b", b],
        ["c", c],
        ["d", d],
      ]),
      ["a", "c", "d"],
    ),
    sesionDe: () => ({ principal: "local" }),
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${String((servidor.address() as AddressInfo).port)}`;
  cerrar = () =>
    new Promise((ok) =>
      servidor.close(() => {
        ok();
      }),
    );
});

afterAll(async () => {
  await cerrar();
  rmSync(raiz, { recursive: true, force: true });
});

describe("el servicio de lectura: la capa de acceso", () => {
  it("la portada nombra solo las KB con acceso", async () => {
    const r = await pedir("/");
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toContain('href="/a/"');
    expect(r.cuerpo).not.toContain('href="/b/"');
  });

  it("el índice de una KB con acceso lista sus páginas, y la página sirve su cuerpo", async () => {
    const i = await pedir("/a/");
    expect(i.estado).toBe(200);
    expect(i.cuerpo).toContain('href="/a/n01"');
    expect(i.cuerpo).not.toContain("sin-pagina");
    const p = await pedir("/a/n01");
    expect(p.estado).toBe(200);
    expect(p.cuerpo).toContain('<p class="org-p">El cuerpo de <a href="/a/n02">dos</a>.</p>');
    expect(p.cuerpo).toContain("<title>Uno</title>");
  });

  it("lo de una KB sin acceso es idéntico a lo de una que no existe, y no lleva ninguna marca suya", async () => {
    const rutas = (kb: string) => [
      `/${kb}/`,
      `/${kb}/n01`,
      `/${kb}/solo-${MARCA_B}`,
      `/${kb}/no-hay`,
      `/${kb}/%2E%2E`,
      `/${kb}/..%2F..%2Fa%2Fpaginas%2Fn01`,
      `/${kb}/n01?x=1`,
      `/${kb}/n01/mas`,
      `/${kb}`,
    ];
    const conB = rutas("b");
    const conZ = rutas("z");
    for (let i = 0; i < conB.length; i++) {
      for (const metodo of ["GET", "HEAD"]) {
        const rb = await pedir(conB[i] ?? "", metodo);
        const rz = await pedir(conZ[i] ?? "", metodo);
        expect(rb, `${metodo} ${conB[i] ?? ""}`).toEqual(rz);
        expect(rb.cuerpo + JSON.stringify(rb.cabeceras)).not.toContain(MARCA_B);
      }
    }
  });

  it("/<id> va a la página solo en las KB con acceso: nunca nombra otra", async () => {
    const r = await pedir("/n01");
    expect(r.estado).toBe(302);
    expect(r.cabeceras["location"]).toBe("/a/n01");
    const soloB = await pedir(`/solo-${MARCA_B}`);
    expect(soloB).toEqual(await pedir("/no-esta-en-ninguna"));
    expect(soloB.cuerpo).not.toContain(MARCA_B);
  });

  it("las cabeceras de seguridad en toda respuesta (200, 302, 404, 405 y 500)", async () => {
    for (const [ruta, metodo, estado] of [
      ["/", "GET", 200],
      ["/a/n01", "GET", 200],
      ["/n01", "GET", 302],
      ["/b/n01", "GET", 404],
      ["/_/r/x.js", "GET", 404],
      ["/a/n01", "POST", 405],
      ["/a/mala", "GET", 500],
    ] as const) {
      const r = await pedir(ruta, metodo);
      expect(r.estado, `${metodo} ${ruta}`).toBe(estado);
      for (const [k, v] of Object.entries(ESPERADAS))
        expect(r.cabeceras[k], `${metodo} ${ruta}: ${k}`).toBe(v);
    }
  });

  it("lo interpolado va escapado, y lo servido no lleva scripts ni atributos de evento ni style", async () => {
    const i = await pedir("/a/");
    expect(i.cuerpo).toContain(
      "Dos &lt;script&gt;alert(1)&lt;/script&gt; &quot;y&quot; &#39;z&#39;",
    );
    for (const ruta of ["/", "/a/", "/a/n01", "/a/n02", "/a/mala", "/b/n01", "/no-esta"]) {
      const r = await pedir(ruta);
      expect(r.cuerpo, ruta).not.toMatch(/<script|\son[a-z]+=|\sstyle=/i);
    }
  });

  it("un índice roto o con entradas sin forma deja la KB sin páginas, sin tumbar /<id>", async () => {
    expect((await pedir("/c/")).estado).toBe(200);
    expect((await pedir("/d/")).estado).toBe(200);
    const r = await pedir("/n01");
    expect(r.estado).toBe(302);
    expect(r.cabeceras["location"]).toBe("/a/n01");
  });

  it("una KB sin nombre no se configura (sería un enlace «//»)", () => {
    expect(() => new AccesoFijo(new Map([["", raiz]]), [""])).toThrow();
  });

  it("una entidad fuera de Unicode en el cuerpo: la página de «no se puede mostrar», no un 500 vacío", async () => {
    const r = await pedir("/a/entidad");
    expect(r.estado).toBe(500);
    expect(r.cuerpo).toContain("no se puede mostrar");
  });

  it("un cuerpo del almacén que no pasa la lista cerrada no se sirve: 500 sin el contenido", async () => {
    const r = await pedir("/a/mala");
    expect(r.estado).toBe(500);
    expect(r.cuerpo).not.toContain("alert(1)");
  });

  it("nunca lee fuera del almacén: un id que no está en el índice no abre un fichero, aunque exista", async () => {
    // Un fichero de página sin entrada en el índice (lo deja un almacén a medias, o alguien a mano).
    writeFileSync(join(raiz, "a", "paginas", ficheroDePagina("escondida")), "<p>escondida</p>");
    expect((await pedir("/a/escondida")).estado).toBe(404);
  });

  it("«Editar» solo si el servicio lo tiene configurado, escapado, en la página y en el índice", async () => {
    expect((await pedir("/a/n01")).cuerpo).not.toContain("mw-editar");
    const otro = crearServicio({
      autorizador: new AccesoFijo(new Map([["a", join(raiz, "a")]]), ["a"]),
      editar: (kb, id) => `http://editor.example/e?kb=${kb}&nodo=${id ?? ""}"x`,
      sesionDe: () => ({ principal: "local" }),
    });
    await new Promise<void>((ok) => otro.listen(0, "127.0.0.1", ok));
    const b2 = `http://127.0.0.1:${String((otro.address() as AddressInfo).port)}`;
    try {
      const p = await (await fetch(`${b2}/a/n01`)).text();
      expect(p).toContain('id="mw-editar" href="http://editor.example/e?kb=a&amp;nodo=n01&quot;x"');
      const i = await (await fetch(`${b2}/a/`)).text();
      expect(i).toContain('href="http://editor.example/e?kb=a&amp;nodo=&quot;x"');
    } finally {
      await new Promise((ok) =>
        otro.close(() => {
          ok(undefined);
        }),
      );
    }
  });
});
