// SPDX-License-Identifier: GPL-3.0-or-later
// La configuración del demonio del lector en local (desarrollo/demonio-lector.ts): lo que tiene
// que ver con la identidad, fijado. Que el demonio la acepta y lo que hace con ella lo prueba
// pruebas/navegador/entorno/oidc-lector.spec.ts.
import { describe, expect, it } from "vitest";
import { GRUPO_DEMONIO } from "../../desarrollo/authentik.ts";
import {
  configuracionLector,
  ETIQUETA_LECTOR,
  fijacionLector,
  KB_LECTOR,
  PAGINAS_LECTOR,
  TITULO_SITIO_LECTOR,
} from "../../desarrollo/demonio-lector.ts";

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
