// SPDX-License-Identifier: GPL-3.0-or-later
// La configuración del demonio del lector en local (desarrollo/demonio-lector.ts): lo que tiene
// que ver con la identidad, fijado. Que el demonio la acepta y lo que hace con ella lo prueba
// pruebas/navegador/entorno/oidc-lector.spec.ts.
import { describe, expect, it } from "vitest";
import { GRUPO_DEMONIO } from "../../desarrollo/authentik.ts";
import {
  componentesDe,
  componentesLector,
  configuracionLector,
  DIR_COMPONENTES,
  ejecutar,
  ETIQUETA_LECTOR,
  fijacionLector,
  KB_LECTOR,
  PAGINA_COMPONENTE,
  PAGINAS_LECTOR,
  TITULO_SITIO_LECTOR,
} from "../../desarrollo/demonio-lector.ts";
import { leerRuta } from "../../src/servicio/bff/rutas.ts";

const c = configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 9476 });
const lineas = c.split("\n");

describe("la configuración del demonio del lector", () => {
  it("los tokens de la aplicación del lector: su emisor, su JWKS y su audiencia", () => {
    expect(lineas).toContain('issuer = "http://localhost:9476/application/o/mae-web-lector/"');
    expect(lineas).toContain(
      'jwks_url = "http://localhost:9476/application/o/mae-web-lector/jwks/"',
    );
    expect(lineas).toContain('canonical_resource_uri = "https://127.0.0.1:9478"');
  });
  it("la puerta de grupo del demonio, como el del entorno", () => {
    expect(lineas).toContain('groups_claim = "groups"');
    expect(lineas).toContain(`allowed_groups = ["${GRUPO_DEMONIO}"]`);
  });
  it("el sitio vivo, y nada más que lo pida: ni tokens propios, ni /ws, ni kb/query", () => {
    expect(lineas).toContain("site_enabled = true");
    expect(c).not.toMatch(/self_issued_tokens_enabled|ws_enabled|kb_query_enabled/);
  });
  it("la portada de la KB y el título del sitio, en sus tablas, después de todo lo de [oauth]; nunca la vista vieja", () => {
    const tablas = lineas.filter((l) => l.startsWith("["));
    expect(tablas.slice(-3)).toEqual(["[oauth]", "[oauth.site_home]", "[oauth.site_title]"]);
    const tras = (tabla: string) => lineas[lineas.indexOf(tabla) + 1];
    expect(tras("[oauth.site_home]")).toBe(`"${KB_LECTOR}" = "${PAGINAS_LECTOR.portada.id}"`);
    expect(tras("[oauth.site_title]")).toBe(`"${KB_LECTOR}" = "${TITULO_SITIO_LECTOR}"`);
    expect(c).not.toContain("webview_enabled");
  });
  it("con firmaObligatoria, como en un despliegue real: require_signed_content_ops en [collab.auth], y sin ella, nada", () => {
    const con = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      editor: { origen: "https://127.0.0.1:9477", topeSesionS: 75, firmaObligatoria: true },
    }).split("\n");
    const k = "require_signed_content_ops = true";
    expect(con.filter((l) => l === k)).toHaveLength(1);
    // En [collab.auth]: después de su cabecera y antes de la tabla siguiente.
    expect(con.indexOf(k)).toBeGreaterThan(con.indexOf("[collab.auth]"));
    expect(con.indexOf(k)).toBeLessThan(con.indexOf("[oauth]"));
    const sin = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      editor: { origen: "https://127.0.0.1:9477", topeSesionS: 75 },
    });
    expect(sin).not.toContain("require_signed_content_ops");
    expect(c).not.toContain("require_signed_content_ops");
  });
  it("con segundoFactor: second_factor_amr «mfa» y su ventana, en [oauth]; sin él, nada", () => {
    const con = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      segundoFactor: true,
    }).split("\n");
    const amr = 'second_factor_amr = ["mfa"]';
    expect(con.filter((l) => l === amr)).toHaveLength(1);
    expect(con).toContain("second_factor_max_age_secs = 900");
    // En [oauth]: después de su cabecera y antes de la tabla siguiente.
    const siguiente = con.findIndex((l, i) => i > con.indexOf("[oauth]") && l.startsWith("["));
    expect(con.indexOf(amr)).toBeGreaterThan(con.indexOf("[oauth]"));
    expect(con.indexOf(amr)).toBeLessThan(siguiente);
    expect(c).not.toContain("second_factor");
  });
  it("con el editor a través del servidor: /ws, mis KB y la vinculación, solo desde el origen del servidor, dentro de [oauth]", () => {
    const e = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      editor: { origen: "https://127.0.0.1:9477", topeSesionS: 75 },
    }).split("\n");
    const claves = [
      "kb_query_enabled = true",
      "identity_binding_enabled = true",
      "ws_enabled = true",
      "self_issued_tokens_enabled = true",
      'ws_allowed_origins = ["https://127.0.0.1:9477"]',
      "ws_accept_bound_idp = true",
      "ws_max_idp_session_secs = 75",
      "ws_renew_lead_secs = 60",
    ];
    for (const k of claves) {
      expect(e).toContain(k);
      // En [oauth]: después de su cabecera y antes de la primera tabla de dentro.
      expect(e.indexOf(k)).toBeGreaterThan(e.indexOf("[oauth]"));
      expect(e.indexOf(k)).toBeLessThan(e.indexOf("[oauth.site_home]"));
    }
    // Sin la opción, nada de eso (el test de arriba: ni ws_enabled ni kb_query_enabled).
    for (const k of claves) expect(lineas).not.toContain(k);
    for (const editor of [
      { origen: "https://127.0.0.1:9477/", topeSesionS: 75 },
      { origen: 'https://a"b', topeSesionS: 75 },
      { origen: "https://127.0.0.1:9477", topeSesionS: 0 },
      { origen: "https://127.0.0.1:9477", topeSesionS: 1.5 },
    ])
      expect(
        () => configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 9476, editor }),
        JSON.stringify(editor),
      ).toThrow();
  });
  it("los componentes (MAE #1013), solo con la opción: su tabla, la última, con el directorio de la KB del lector", () => {
    // Sin la opción, o con false, nada: un componente que no carga no para el demonio de las demás.
    expect(c).not.toContain("site_components");
    expect(
      configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 9476, componentes: false }),
    ).toBe(c);
    const k = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      componentes: true,
    }).split("\n");
    const tablas = k.filter((l) => l.startsWith("["));
    expect(tablas.slice(-4)).toEqual([
      "[oauth]",
      "[oauth.site_home]",
      "[oauth.site_title]",
      "[oauth.site_components]",
    ]);
    expect(k[k.indexOf("[oauth.site_components]") + 1]).toBe(
      `"${KB_LECTOR}" = "/d/${DIR_COMPONENTES}"`,
    );
    expect(k.filter((l) => l.includes(DIR_COMPONENTES))).toHaveLength(1);
    // Lo demás, igual que sin la opción.
    expect(k.slice(0, k.indexOf("[oauth.site_components]"))).toEqual(lineas.slice(0, -1));
  });
  it("solo en 127.0.0.1", () => {
    expect(lineas).toContain('bind = "127.0.0.1:9478"');
    expect(lineas).toContain('bind = "127.0.0.1:0"');
    expect(c).not.toContain("0.0.0.0");
  });
  it("un puerto que no lo es, o un directorio que no cabe en TOML, no da configuración", () => {
    expect(() => configuracionLector({ dir: "/d", puerto: 0, puertoAuthentik: 9476 })).toThrow();
    expect(() =>
      configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 70000 }),
    ).toThrow();
    expect(() =>
      configuracionLector({ dir: '/d"x', puerto: 9478, puertoAuthentik: 9476 }),
    ).toThrow();
  });
});

describe("la KB del lector", () => {
  it("dos páginas con sus id, la portada enlaza con la otra, y las dos con la etiqueta", () => {
    const f = fijacionLector();
    expect(Object.keys(f).sort()).toEqual(["otra.org", "portada.org"]);
    expect(f["portada.org"]).toContain(`:ID: ${PAGINAS_LECTOR.portada.id}\n`);
    expect(f["portada.org"]).toContain(`[[id:${PAGINAS_LECTOR.otra.id}][la otra página]]`);
    expect(f["otra.org"]).toContain(`:ID: ${PAGINAS_LECTOR.otra.id}\n`);
    for (const t of Object.values(f)) expect(t).toContain(`#+filetags: :${ETIQUETA_LECTOR}:\n`);
  });
});

describe("los componentes del lector (MAE #1013)", () => {
  const f = componentesLector();
  const manifiesto = f["components.toml"] ?? "";
  it("el manifiesto nombra exactamente los ficheros que se escriben", () => {
    const nombrados = [
      ...manifiesto.matchAll(/^(?:template|script|stylesheet|file) = "([^"]+)"$/gm),
    ].map((m) => m[1]);
    expect([...new Set(nombrados), "components.toml"].sort()).toEqual(Object.keys(f).sort());
  });
  it("copy-link (un guion y una hoja) y versions (la página PAGINA_COMPONENTE), del ejemplo de MAE", () => {
    expect([...manifiesto.matchAll(/^name = "([^"]+)"$/gm)].map((m) => m[1])).toEqual([
      "copy-link",
      "versions",
      PAGINA_COMPONENTE.nombre,
    ]);
    expect(manifiesto).toContain('script = "copy-link.js"');
    expect(manifiesto).toContain(`title = "${PAGINA_COMPONENTE.titulo}"`);
    expect(f["copy-link.js"]).toContain(
      'globalThis.mae?.site?.register({ id: "copy-link", init });',
    );
    expect(JSON.parse(f["versions.json"] ?? "")).toHaveLength(3);
  });
  it("el nombre de la página es uno que el lector deja pasar", () => {
    expect(leerRuta(`/kb/${KB_LECTOR}/site/${PAGINA_COMPONENTE.nombre}`)).toEqual({
      tipo: "sitio",
      kb: KB_LECTOR,
      nombre: PAGINA_COMPONENTE.nombre,
    });
  });
});

describe("los componentes de los documentos (componentes/documentos)", () => {
  const f = componentesDe("componentes/documentos");
  const manifiesto = f["components.toml"] ?? "";
  it("el manifiesto nombra exactamente los ficheros del directorio", () => {
    const nombrados = [
      ...manifiesto.matchAll(/^(?:template|script|stylesheet|file) = "([^"]+)"$/gm),
    ].map((m) => m[1]);
    expect([...new Set(nombrados), "components.toml"].sort()).toEqual(Object.keys(f).sort());
  });
  it("toda clase de sus plantillas y de su hoja empieza por «site-» (el saneado de MAE quita las demás)", () => {
    const clases = Object.entries(f).flatMap(([nombre, texto]) =>
      nombre.endsWith(".html")
        ? [...texto.matchAll(/class="([^"{}]*)"/g)].flatMap((m) => (m[1] ?? "").split(/\s+/))
        : nombre.endsWith(".css")
          ? [...texto.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1] ?? "")
          : [],
    );
    expect(clases.length).toBeGreaterThan(0);
    for (const c of clases) expect(c, c).toMatch(/^site-/);
  });
  it("los atributos data- y role que usan sus plantillas están declarados en el manifiesto", () => {
    const declarados = new Set(
      [...manifiesto.matchAll(/^attributes = \[(.*)\]$/gm)].flatMap((m) =>
        [...(m[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]),
      ),
    );
    for (const [nombre, texto] of Object.entries(f))
      if (nombre.endsWith(".html"))
        for (const m of texto.matchAll(/\s((?:data-[a-z-]+)|role)="/g))
          expect(declarados.has(m[1] ?? ""), `${nombre}: ${m[1] ?? ""}`).toBe(true);
  });
  it("el texto del aviso del repositorio es un ejemplo: sin direcciones ni nombres de un despliegue", () => {
    const datos = JSON.parse(f["aviso-copia.json"] ?? "") as Record<string, unknown>;
    expect(Object.keys(datos)).toEqual(["texto"]);
    expect(String(datos["texto"])).not.toMatch(/https?:|\.[a-z]{2,}\/|@/);
  });
});

describe("las portadas de otras KB ([oauth.site_home])", () => {
  it("cada una en la tabla, tras la del lector; la del lector no se pisa", () => {
    const e = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      portadas: { "kb-espejo": "8d25f512-a46f-4fa8-9cbc-5f4c1e724a90", [KB_LECTOR]: "otra" },
    }).split("\n");
    const i = e.indexOf("[oauth.site_home]");
    expect(e.slice(i + 1, i + 3)).toEqual([
      expect.stringMatching(new RegExp(`^"${KB_LECTOR}" = `)),
      '"kb-espejo" = "8d25f512-a46f-4fa8-9cbc-5f4c1e724a90"',
    ]);
    expect(e).not.toContain(`"${KB_LECTOR}" = "otra"`);
  });
  it("lo que no cabe en una cadena de TOML no arranca", () => {
    expect(() =>
      configuracionLector({
        dir: "/d",
        puerto: 9478,
        puertoAuthentik: 9476,
        portadas: { a: 'x"' },
      }),
    ).toThrow("no cabe en una cadena de TOML");
  });
});

describe("los lectores por el claim del grupo (MAE #1294)", () => {
  it("[directory] con source «claims» y cada KB con sus grupos; sin la opción, nada de [directory]", () => {
    const con = configuracionLector({
      dir: "/d",
      puerto: 9478,
      puertoAuthentik: 9476,
      lectoresPorClaim: { "kb-a": ["g-uno", "g-dos"], "kb-b": ["g-tres"] },
    });
    expect(con).toContain(
      '[directory]\nsource = "claims"\n[directory.kbs]\n"kb-a" = ["g-uno", "g-dos"]\n"kb-b" = ["g-tres"]\n',
    );
    expect(con).toContain('groups_claim = "groups"');
    expect(configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 9476 })).not.toContain(
      "[directory]",
    );
  });
  it("un grupo o una KB que no cabe en una cadena de TOML no se escribe", () => {
    for (const lectoresPorClaim of [{ "kb-a": ['g"x'] }, { 'kb"a': ["g"] }])
      expect(() =>
        configuracionLector({ dir: "/d", puerto: 9478, puertoAuthentik: 9476, lectoresPorClaim }),
      ).toThrow(/TOML/);
  });
});

// Una orden que falla sin escribir nada en stderr (docker create parado por el plazo) tiene que decir
// por qué: antes, el error quedaba en «docker create imagen: » y nada más.
describe("ejecutar: el error dice la causa", () => {
  it("parada por el plazo, sin nada en stderr: la señal y el plazo", async () => {
    await expect(
      ejecutar(process.execPath, ["-e", "setTimeout(() => undefined, 10000)"], undefined, 200),
    ).rejects.toThrow(/: parada por SIGTERM \(plazo de 200 ms\)$/);
  });
  it("sale con un código y escribe en stderr: el código y lo que escribió", async () => {
    await expect(
      ejecutar(process.execPath, ["-e", "process.stderr.write('sin sitio'); process.exit(3)"]),
    ).rejects.toThrow(/: código 3: sin sitio$/);
  });
});
