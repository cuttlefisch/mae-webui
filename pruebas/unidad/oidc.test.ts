// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión OIDC (src/editor/oidc.ts; hoy, la de cada sesión del servidor, src/servicio/sesion/) contra
// un proveedor de mentira: PKCE S256, el state y el nonce, lo que se comprueba del token de identidad
// (emisor, audiencias, plazos, segundo factor), los tokens nuevos de cada token() con la renovación (de
// una en una, con rotación), salir (revocar) y que ningún token se guarda ni sale en una URL. De punta a
// punta, contra authentik: pruebas/navegador/entorno/oidc-editor.spec.ts y oidc-lector.spec.ts.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALCANCES,
  aleatorio,
  base64url,
  basica,
  comprobarConfiguracion,
  ErrorDeToken,
  MENSAJE_SIN_SEGUNDO_FACTOR,
  MENSAJE_TERMINADA,
  reclamaciones,
  ProveedorSinRespuesta,
  retoS256,
  SesionOidc,
  SinSesion,
} from "../../src/editor/oidc.ts";
import {
  AUDIENCIA,
  CLIENTE,
  CONFIG,
  Proveedor,
  type Retoque,
  s256,
} from "../comun/proveedor-oidc.ts";
import { tokenConReclamaciones } from "../comun/token-de-prueba.ts";

async function dentro(p: Proveedor = new Proveedor()): Promise<{ p: Proveedor; s: SesionOidc }> {
  const s = p.sesion();
  const e = await s.completar(p.autorizar(await s.iniciar()));
  expect(e.estado).toBe("dentro");
  return { p, s };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("un proveedor que no contesta no es una entrada negada (ProveedorSinRespuesta)", () => {
  it("la red, o un 5xx, al descubrimiento o al canje: ProveedorSinRespuesta; un 4xx del canje, no", async () => {
    const intento = async (p: Proveedor) => {
      const s = p.sesion();
      const vuelta = p.autorizar(await s.iniciar());
      return s.completar(vuelta).then(
        () => undefined,
        (e: unknown) => e,
      );
    };
    // El canje: la red, y un 5xx.
    let p = new Proveedor();
    const bien = p.pedir;
    let falla = false;
    p.pedir = (u, i) =>
      falla && u.includes("token") ? Promise.reject(new TypeError("fetch failed")) : bien(u, i);
    const s0 = p.sesion();
    const v0 = p.autorizar(await s0.iniciar());
    falla = true;
    expect(
      await s0.completar(v0).then(
        () => undefined,
        (e: unknown) => e,
      ),
    ).toBeInstanceOf(ProveedorSinRespuesta);
    p = new Proveedor();
    p.errorToken = { estado: 502, error: "x" };
    expect(await intento(p)).toBeInstanceOf(ProveedorSinRespuesta);
    // Que no da abasto (429, 408): tampoco es una negativa.
    for (const estado of [429, 408]) {
      p = new Proveedor();
      p.errorToken = { estado, error: "x" };
      expect(await intento(p), String(estado)).toBeInstanceOf(ProveedorSinRespuesta);
    }
    // Un corte a mitad del cuerpo del punto de token.
    p = new Proveedor();
    const entero = p.pedir;
    p.pedir = async (u, i) => {
      const r = await entero(u, i);
      return u.includes("token")
        ? { status: r.status, text: () => Promise.reject(new TypeError("terminated")) }
        : r;
    };
    expect(await intento(p)).toBeInstanceOf(ProveedorSinRespuesta);
    // Un 4xx: el proveedor contestó y dijo que no.
    p = new Proveedor();
    p.errorToken = { estado: 400, error: "invalid_grant" };
    const negado = await intento(p);
    expect(negado).toBeInstanceOf(ErrorDeToken);
    expect(negado).not.toBeInstanceOf(ProveedorSinRespuesta);
    // Un código que no es ASCII imprimible (con un NUL, authentik contesta 500): no se
    // canjea, es una negativa, y el punto de token no se entera.
    for (const code of ["a\u0000b", "\u0000", "ñ", "a".repeat(2049)]) {
      p = new Proveedor();
      const delProveedor = p.pedir;
      let alToken = 0;
      p.pedir = (u, i) => {
        if (u.includes("token")) alToken++;
        return delProveedor(u, i);
      };
      const s1 = p.sesion();
      const v1 = p.autorizar(await s1.iniciar());
      const e1 = await s1.completar({ ...v1, code }).then(
        () => undefined,
        (x: unknown) => x,
      );
      expect(e1, JSON.stringify(code.slice(0, 5))).toBeInstanceOf(Error);
      expect(e1).not.toBeInstanceOf(ProveedorSinRespuesta);
      expect(alToken).toBe(0);
    }
    // El descubrimiento, que no contesta: ya al empezar.
    p = new Proveedor();
    p.pedir = () => Promise.reject(new TypeError("fetch failed"));
    await expect(p.sesion().iniciar()).rejects.toBeInstanceOf(ProveedorSinRespuesta);
  });
});

describe("PKCE (RFC 7636)", () => {
  it("el reto S256 del ejemplo del RFC 7636 (apéndice B)", async () => {
    const verificador = base64url(
      Uint8Array.from([
        116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77,
        105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
      ]),
    );
    expect(verificador).toHaveLength(43);
    expect(await retoS256(verificador)).toBe(s256(verificador));
    expect(await retoS256(verificador)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("el reto es SHA-256 en base64url sin relleno, para cualquier verificador", async () => {
    for (let i = 0; i < 20; i++) {
      const v = randomBytes(32).toString("base64url");
      expect(await retoS256(v)).toBe(s256(v));
    }
  });

  it("un verificador fuera de RFC 7636 4.1 (corto, largo u otros caracteres) no se usa", async () => {
    await expect(retoS256("a".repeat(42))).rejects.toThrow(/verificador/);
    await expect(retoS256("a".repeat(129))).rejects.toThrow(/verificador/);
    await expect(retoS256(`${"a".repeat(42)}+`)).rejects.toThrow(/verificador/);
    await expect(retoS256("a".repeat(43))).resolves.toBe(s256("a".repeat(43)));
  });

  it("los valores al azar: 32 bytes en base64url (43 caracteres), uno distinto cada vez", () => {
    const vistos = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const v = aleatorio();
      expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
      vistos.add(v);
    }
    expect(vistos.size).toBe(50);
    expect(() => aleatorio(() => new Uint8Array(16))).toThrow(/32 bytes/);
  });

  it("la URL de autorización: código, S256 con el reto del verificador que se manda luego, state, nonce, la vuelta y los alcances; nada más", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const u = new URL(await s.iniciar());
    expect(u.origin + u.pathname).toBe("https://idp.example/application/o/authorize/");
    expect([...u.searchParams.keys()].sort()).toEqual(
      [
        "client_id",
        "code_challenge",
        "code_challenge_method",
        "nonce",
        "redirect_uri",
        "response_type",
        "scope",
        "state",
      ].sort(),
    );
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("client_id")).toBe(CLIENTE);
    expect(u.searchParams.get("redirect_uri")).toBe(CONFIG.vuelta);
    expect(u.searchParams.get("scope")).toBe(ALCANCES.join(" "));
    expect(ALCANCES).toEqual(["openid", "profile", "offline_access", "mae-daemon"]);
    const { code, state } = p.autorizar(u.href);
    await s.completar({ code, state });
    const canje = p.peticiones.find((q) => q.campos["grant_type"] === "authorization_code");
    expect(canje?.campos["code_verifier"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s256(canje?.campos["code_verifier"] ?? "")).toBe(u.searchParams.get("code_challenge"));
    // El verificador no sale nunca en la URL.
    expect(u.href).not.toContain(canje?.campos["code_verifier"] ?? "-");
  });

  it("cada entrada, con su verificador, su state y su nonce nuevos", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const a = new URL(await s.iniciar()).searchParams;
    const b = new URL(await s.iniciar()).searchParams;
    for (const k of ["code_challenge", "state", "nonce"]) expect(a.get(k)).not.toBe(b.get(k));
    expect(new Set([a.get("state"), a.get("nonce"), a.get("code_challenge")]).size).toBe(3);
  });
});

describe("el state y el nonce", () => {
  it("una vuelta con otro state no se acepta, y no gasta la entrada en curso", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const { code, state } = p.autorizar(await s.iniciar());
    await expect(s.completar({ code, state: `${state}x` })).rejects.toThrow(/state/);
    await expect(s.completar({ code })).rejects.toThrow(/state/);
    expect(p.peticiones.some((q) => q.url.endsWith("/token/"))).toBe(false);
    expect((await s.completar({ code, state })).estado).toBe("dentro");
  });

  it("el state es de un solo uso: la misma vuelta otra vez no se acepta", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const v = p.autorizar(await s.iniciar());
    await s.completar(v);
    await expect(s.completar(v)).rejects.toThrow(/state/);
  });

  it("sin entrada en curso, ninguna vuelta vale; y una entrada nueva deja sin valor la anterior", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    await expect(s.completar({ code: "c", state: "s" })).rejects.toThrow(/state/);
    const vieja = p.autorizar(await s.iniciar());
    const nueva = p.autorizar(await s.iniciar());
    await expect(s.completar(vieja)).rejects.toThrow(/state/);
    expect((await s.completar(nueva)).estado).toBe("dentro");
  });

  it("una entrada de hace más de 10 minutos no se completa", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const v = p.autorizar(await s.iniciar());
    p.ahora += 10 * 60_000 + 1;
    await expect(s.completar(v)).rejects.toThrow(/tardó/);
    expect(s.estado.estado).toBe("fuera");
  });

  it("un token de identidad con otro nonce no abre sesión, y su renovación se revoca", async () => {
    const p = new Proveedor();
    p.retoque = (r) => {
      r["nonce"] = "otro";
    };
    const s = p.sesion();
    await expect(s.completar(p.autorizar(await s.iniciar()))).rejects.toThrow(/nonce/);
    expect(s.estado.estado).toBe("error");
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
    await vi.waitFor(() => {
      expect(p.revocados).toEqual(["renovacion-1"]);
    });
  });

  it("un token de identidad sin nonce, en la entrada, no abre sesión", async () => {
    const p = new Proveedor();
    p.retoque = (r) => {
      delete r["nonce"];
    };
    const s = p.sesion();
    await expect(s.completar(p.autorizar(await s.iniciar()))).rejects.toThrow(/nonce/);
  });

  it("el error de la autorización (p. ej. access_denied) deja fuera, sin pedir tokens", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    const { state } = p.autorizar(await s.iniciar());
    const e = await s.completar({ state, error: "access_denied" });
    expect(e).toEqual({ estado: "fuera", mensaje: "El proveedor no dio acceso (access_denied)." });
    expect(p.peticiones.some((q) => q.url.endsWith("/token/"))).toBe(false);
  });
});

describe("lo que se comprueba del token de identidad", () => {
  const casos: [string, Retoque, RegExp][] = [
    ["de otro emisor", (r) => (r["iss"] = "https://otro.example/"), /emisor/],
    ["sin este cliente en aud", (r) => (r["aud"] = [AUDIENCIA]), /cliente/],
    [
      "con una audiencia de más",
      (r) => (r["aud"] = [CLIENTE, AUDIENCIA, "https://x"]),
      /audiencia/,
    ],
    ["con azp de otro cliente", (r) => (r["azp"] = "otro"), /azp/],
    ["caducado", (r) => (r["exp"] = 1_799_999_000), /caduc/],
    ["del futuro", (r) => (r["iat"] = 1_800_000_500), /futuro/],
    ["sin sub", (r) => delete r["sub"], /sub/],
    ["con token_type que no es Bearer", (_r, c) => (c["token_type"] = "DPoP"), /Bearer/],
    ["sin token de acceso", (_r, c) => delete c["access_token"], /acceso/],
    ["con un token de acceso que no es un JWT", (_r, c) => (c["access_token"] = "a b"), /acceso/],
  ];
  it.each(casos)("%s: no abre sesión", async (_n, retoque, error) => {
    const p = new Proveedor();
    p.retoque = retoque;
    const s = p.sesion();
    await expect(s.completar(p.autorizar(await s.iniciar()))).rejects.toThrow(error);
    expect(s.estado.estado).toBe("error");
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
  });

  it("aud como texto (solo el cliente) vale; azp del cliente vale", async () => {
    const p = new Proveedor();
    p.retoque = (r) => {
      r["aud"] = CLIENTE;
      r["azp"] = CLIENTE;
    };
    await dentro(p);
  });

  it("sin «mfa» en amr (o sin amr, como tras un enlace de recuperación): no hay sesión, y se pide volver a entrar", async () => {
    for (const amr of [["pwd"], undefined, [], ["mfa-no"]]) {
      const p = new Proveedor();
      p.amr = amr;
      const s = p.sesion();
      const e = await s.completar(p.autorizar(await s.iniciar()));
      expect(e).toEqual({ estado: "sin-segundo-factor", mensaje: MENSAJE_SIN_SEGUNDO_FACTOR });
      await expect(s.token()).rejects.toThrow(MENSAJE_SIN_SEGUNDO_FACTOR);
      await vi.waitFor(() => {
        expect(p.revocados).toEqual(["renovacion-1"]);
      });
    }
    expect(MENSAJE_SIN_SEGUNDO_FACTOR).toMatch(/segundo factor.*Vuelve a entrar/);
  });

  it("dentro: quién es (sub, nombre, usuario y grupos), sin ningún token", async () => {
    const { s } = await dentro();
    expect(s.estado).toEqual({
      estado: "dentro",
      quien: {
        sub: "sujeto-1",
        nombre: "Usuario 1",
        usuario: "usuario1",
        grupos: ["grupo-prueba-editores"],
      },
    });
  });

  it("sin token de renovación (sin offline_access) no hay sesión: no se podría renovar", async () => {
    const p = new Proveedor();
    p.retoque = (_r, c) => {
      delete c["refresh_token"];
    };
    const s = p.sesion();
    await expect(s.completar(p.autorizar(await s.iniciar()))).rejects.toThrow(/renovación/);
  });
});

describe("token(): cada token, una vez; los siguientes, renovados", () => {
  it("el primero es el de la entrada; los siguientes, uno nuevo de la renovación cada vez, con el último token de renovación", async () => {
    const { p, s } = await dentro();
    const t1 = await s.token();
    const t2 = await s.token();
    const t3 = await s.token();
    expect([t1, t2, t3]).toEqual(p.dados);
    expect(new Set([t1, t2, t3]).size).toBe(3);
    const renovaciones = p.peticiones
      .filter((q) => q.campos["grant_type"] === "refresh_token")
      .map((q) => q.campos["refresh_token"]);
    expect(renovaciones).toEqual(["renovacion-1", "renovacion-2"]);
  });

  it("a la vez, de una en una: nunca dos renovaciones en vuelo (con rotación, la segunda fallaría)", async () => {
    const { p, s } = await dentro();
    await s.token();
    const todos = await Promise.all([s.token(), s.token(), s.token(), s.token()]);
    expect(new Set(todos).size).toBe(4);
    expect(p.maxEnVuelo).toBe(1);
    expect(s.estado.estado).toBe("dentro");
  });

  it("un token de la entrada que vence en menos de un minuto no se da: se renueva", async () => {
    const { p, s } = await dentro();
    p.ahora += 241_000;
    const t = await s.token();
    expect(t).toBe(p.dados[1]);
    expect(p.dados).toHaveLength(2);
  });

  it("si la renovación ya no vale (invalid_grant), la sesión termina y se pide volver a entrar", async () => {
    const { p, s } = await dentro();
    await s.token();
    p.renovaciones.clear();
    await expect(s.token()).rejects.toThrow(MENSAJE_TERMINADA);
    expect(s.estado).toEqual({ estado: "terminada", mensaje: MENSAJE_TERMINADA });
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
  });

  it("un fallo pasajero del proveedor (500) no termina la sesión", async () => {
    const { p, s } = await dentro();
    await s.token();
    p.errorToken = { estado: 500, error: "server_error" };
    await expect(s.token()).rejects.toThrow(/500/);
    expect(s.estado.estado).toBe("dentro");
    p.errorToken = undefined;
    expect(await s.token()).toBe(p.dados[1]);
  });

  it("una renovación con un 5xx, aunque diga invalid_grant, no termina la sesión: el proveedor no contestó bien (antes, sí la terminaba)", async () => {
    const { p, s } = await dentro();
    await s.token();
    p.errorToken = { estado: 503, error: "invalid_grant" };
    const e = await s.token().then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ProveedorSinRespuesta);
    expect(e).not.toBeInstanceOf(SinSesion);
    expect(s.estado.estado).toBe("dentro");
    p.errorToken = undefined;
    expect(await s.token()).toBe(p.dados[1]);
  });

  it("un token renovado de otra persona (otro sub): fuera, nunca se sigue como otro", async () => {
    const { p, s } = await dentro();
    await s.token();
    p.sub = "sujeto-2";
    await expect(s.token()).rejects.toThrow(/otra persona/);
    expect(s.estado.estado).toBe("error");
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
  });

  it("un token renovado sin segundo factor (la sesión del proveedor terminó): fuera, y se pide volver a entrar", async () => {
    const { p, s } = await dentro();
    await s.token();
    p.amr = undefined;
    await expect(s.token()).rejects.toThrow(MENSAJE_SIN_SEGUNDO_FACTOR);
    expect(s.estado.estado).toBe("sin-segundo-factor");
  });

  it("un token renovado con otro nonce no vale; sin nonce, sí (OIDC Core 12.2)", async () => {
    const { p, s } = await dentro();
    await s.token();
    expect(await s.token()).toBe(p.dados[1]);
    p.retoque = (r) => {
      r["nonce"] = "otro";
    };
    await expect(s.token()).rejects.toThrow(/nonce/);
  });

  it("sin sesión, token() falla con SinSesion y no pide nada", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
    expect(p.peticiones).toEqual([]);
  });
});

describe("salir", () => {
  it("revoca el token de renovación de ahora (sin poder leer la respuesta: no-cors), olvida todo y da la URL de salida, sin ningún token", async () => {
    const { p, s } = await dentro();
    await s.token();
    await s.token();
    const url = await s.salir();
    expect(p.revocados).toEqual(["renovacion-2"]);
    const rev = p.peticiones.find((q) => q.url.endsWith("/revoke/"));
    expect(rev?.modo).toBe("no-cors");
    expect(rev?.campos).toEqual({
      token: "renovacion-2",
      token_type_hint: "refresh_token",
      client_id: CLIENTE,
    });
    expect(url).toBe("https://idp.example/application/o/mae-web/end-session/");
    expect(s.estado.estado).toBe("fuera");
    await expect(s.token()).rejects.toBeInstanceOf(SinSesion);
  });

  it("una renovación que acaba después de salir no vuelve a abrir la sesión", async () => {
    const { p, s } = await dentro();
    await s.token();
    let soltar: () => void = () => undefined;
    p.retener = new Promise<void>((r) => {
      soltar = r;
    });
    const enVuelo = s.token();
    // Con la renovación ya en el proveedor (que contesta después de salir).
    await vi.waitFor(() => {
      expect(p.enVuelo).toBe(1);
    });
    await s.salir();
    p.retener = undefined;
    soltar();
    await expect(enVuelo).rejects.toBeInstanceOf(SinSesion);
    expect(s.estado.estado).toBe("fuera");
    // La renovación que dio el proveedor a la que estaba en vuelo, revocada también.
    await vi.waitFor(() => {
      expect([...p.renovaciones]).toEqual([]);
    });
  });
});

describe("salir mientras se renueva", () => {
  it("si el proveedor ya no acepta la renovación (se revocó al salir), token() dice que no hay sesión", async () => {
    const { p, s } = await dentro();
    await s.token();
    let soltar: () => void = () => undefined;
    p.retenerAntes = new Promise<void>((r) => {
      soltar = r;
    });
    const enVuelo = s.token();
    await vi.waitFor(() => {
      expect(p.enVuelo).toBe(1);
    });
    await s.salir();
    p.retenerAntes = undefined;
    soltar();
    await expect(enVuelo).rejects.toBeInstanceOf(SinSesion);
    expect(s.estado.estado).toBe("fuera");
  });
});

describe("el descubrimiento", () => {
  const casos: [string, (d: Record<string, unknown>) => void, RegExp][] = [
    ["de otro emisor", (d) => (d["issuer"] = "https://idp.example/"), /otro emisor/],
    ["sin S256", (d) => (d["code_challenge_methods_supported"] = ["plain"]), /S256/],
    ["sin métodos PKCE", (d) => delete d["code_challenge_methods_supported"], /S256/],
    [
      "con el punto de token en otro origen",
      (d) => (d["token_endpoint"] = "https://otro.example/token/"),
      /token_endpoint/,
    ],
    [
      "con la autorización en otro origen",
      (d) => (d["authorization_endpoint"] = "https://otro.example/a/"),
      /authorization_endpoint/,
    ],
    [
      "con la revocación en otro origen",
      (d) => (d["revocation_endpoint"] = "https://otro.example/r/"),
      /revocation_endpoint/,
    ],
  ];
  it.each(casos)("%s: no se empieza ninguna entrada", async (_n, cambio, error) => {
    const p = new Proveedor();
    cambio(p.descubrimiento);
    await expect(p.sesion().iniciar()).rejects.toThrow(error);
  });
});

describe("la configuración", () => {
  it("https, o http solo en el bucle local; sin usuario, fragmento ni consulta en el emisor", () => {
    expect(() => {
      comprobarConfiguracion(CONFIG);
    }).not.toThrow();
    for (const emisor of ["http://localhost:9476/a/", "http://127.0.0.1:9476/a/"]) {
      expect(() => {
        comprobarConfiguracion({ ...CONFIG, emisor });
      }).not.toThrow();
    }
    for (const emisor of [
      "http://idp.example/a/",
      "https://u:p@idp.example/a/",
      "https://idp.example/a/#x",
      "https://idp.example/a/?x=1",
      "ftp://idp.example/",
    ]) {
      expect(() => {
        comprobarConfiguracion({ ...CONFIG, emisor });
      }, emisor).toThrow();
    }
    expect(() => {
      comprobarConfiguracion({ ...CONFIG, vuelta: "http://mae-web.example/v.html" });
    }).toThrow(/vuelta/);
    expect(() => {
      comprobarConfiguracion({ ...CONFIG, audienciaDemonio: CLIENTE });
    }).toThrow(/audiencia/);
    expect(() => {
      comprobarConfiguracion({ ...CONFIG, cliente: "a b" });
    }).toThrow(/client_id/);
  });
});

describe("nunca se guardan ni salen", () => {
  it("una sesión entera (entrar, renovar, salir) no toca ningún almacenamiento del navegador", async () => {
    const tocado: string[] = [];
    const trampa = (nombre: string) =>
      new Proxy(
        {},
        {
          get(_o, k) {
            tocado.push(`${nombre}.${String(k)}`);
            return () => undefined;
          },
        },
      );
    for (const n of ["localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore"]) {
      vi.stubGlobal(n, trampa(n));
    }
    vi.stubGlobal("document", trampa("document"));
    try {
      const { s } = await dentro();
      await s.token();
      await s.token();
      await s.salir();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(tocado).toEqual([]);
  });

  it("el único almacenamiento del SharedWorker es el de la clave de este dispositivo (clave-dispositivo.ts), y solo guarda el registro envuelto", () => {
    const texto = readFileSync(
      new URL("../../src/editor/clave-dispositivo.ts", import.meta.url),
      "utf8",
    )
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
      .join("\n");
    expect(texto).not.toMatch(/localStorage|sessionStorage|document\.cookie|caches\.|cookieStore/);
    // Lo que se pone en la base: solo los campos del registro (soloElRegistro), nada más.
    expect(texto.match(/\.put\(/g)?.length).toBe(1);
    expect(texto).toContain("t.put(soloElRegistro(r), r.huella)");
  });

  it("el código de oidc.ts y de sesion.ts no nombra ningún almacenamiento", () => {
    for (const f of ["oidc.ts", "sesion.ts", "sesion-servidor.ts", "trabajador-compartido.ts"]) {
      const texto = readFileSync(new URL(`../../src/editor/${f}`, import.meta.url), "utf8")
        .split("\n")
        .filter((l) => !l.trim().startsWith("//"))
        .join("\n");
      expect(texto, f).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|cookieStore/,
      );
    }
  });

  it("ningún token (de acceso, de identidad ni de renovación) sale en una URL ni en un registro", async () => {
    const registro: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => {
        registro.push(a.map(String).join(" "));
      });
    }
    const { p, s } = await dentro();
    await s.token();
    await s.token();
    p.errorToken = { estado: 500, error: "server_error" };
    await s.token().catch(() => undefined);
    p.errorToken = undefined;
    const salida = await s.salir();
    const secretos = [...p.dados, ...p.revocados, "renovacion-1", "renovacion-2", "renovacion-3"];
    const urls = [...p.peticiones.map((q) => q.url), salida ?? ""];
    for (const t of secretos) {
      for (const u of urls) expect(u).not.toContain(t);
      for (const l of registro) expect(l).not.toContain(t);
    }
    // Ni el token de identidad: tampoco va como id_token_hint en la URL de salida.
    expect(salida).not.toMatch(/id_token_hint/);
  });

  it("reclamaciones: lee un JWT, y rechaza lo que no lo es", () => {
    expect(reclamaciones(tokenConReclamaciones({ sub: "s" }, "f"))).toEqual({ sub: "s" });
    expect(() => reclamaciones("a.b")).toThrow(/JWT/);
    expect(() => reclamaciones("a..c")).toThrow(/JWT/);
    expect(() =>
      reclamaciones(tokenConReclamaciones({}, "f").replace(/\.[^.]*\./, ".W10.")),
    ).toThrow(/objeto/);
  });
});

describe("cliente confidencial (el servidor, ADR-0005)", () => {
  const SECRETO = "un-secreto-de-prueba-bastante-largo";
  const confidencial = (p: Proveedor) => {
    p.secreto = SECRETO;
    return p.sesion({ ...CONFIG, secreto: SECRETO });
  };

  it("el canje, la renovación y la revocación llevan client_secret_basic, sin client_id ni secreto en el cuerpo", async () => {
    const p = new Proveedor();
    const s = confidencial(p);
    expect((await s.completar(p.autorizar(await s.iniciar()))).estado).toBe("dentro");
    await s.token();
    await s.token();
    await s.salir();
    const alProveedor = p.peticiones.filter((q) => q.metodo === "POST");
    expect(alProveedor.length).toBeGreaterThanOrEqual(3);
    for (const q of alProveedor) {
      expect(q.cabeceras?.["Authorization"]).toBe(basica(CLIENTE, SECRETO));
      expect(q.campos["client_id"]).toBeUndefined();
      expect(JSON.stringify(q.campos)).not.toContain(SECRETO);
    }
    expect(p.revocados).toHaveLength(1);
  });

  it("la URL de autorización no lleva el secreto", async () => {
    const p = new Proveedor();
    const u = await confidencial(p).iniciar();
    expect(u).not.toContain(SECRETO);
    expect(new URL(u).searchParams.get("client_id")).toBe(CLIENTE);
  });

  it("client_secret_basic codifica id y secreto como formulario (RFC 6749 2.3.1)", () => {
    expect(basica("a b", "c:d%")).toBe(`Basic ${btoa("a+b:c%3Ad%25")}`);
  });

  it("un secreto corto o con espacios no se acepta", () => {
    expect(() => {
      comprobarConfiguracion({ ...CONFIG, secreto: "corto" });
    }).toThrow(/secreto/);
    expect(() => {
      comprobarConfiguracion({ ...CONFIG, secreto: "con espacios en medio de él" });
    }).toThrow(/secreto/);
  });

  it("con reutilizarAcceso, el mismo token de acceso mientras le quede vida, sin renovar", async () => {
    const p = new Proveedor();
    p.secreto = SECRETO;
    const s = p.sesion({ ...CONFIG, secreto: SECRETO, reutilizarAcceso: true });
    await s.completar(p.autorizar(await s.iniciar()));
    const a = await s.token();
    const b = await s.token();
    expect(b).toBe(a);
    expect(p.peticiones.filter((q) => q.campos["grant_type"] === "refresh_token")).toEqual([]);
    // Cerca del vencimiento, sí se renueva.
    p.ahora += 3600 * 1000;
    const c = await s.token();
    expect(c).not.toBe(a);
  });

  it("sin reutilizarAcceso (el editor), cada token se da una vez", async () => {
    const { p, s } = await dentro();
    const a = await s.token();
    const b = await s.token();
    expect(b).not.toBe(a);
    expect(p.peticiones.filter((q) => q.campos["grant_type"] === "refresh_token")).toHaveLength(1);
  });
});
