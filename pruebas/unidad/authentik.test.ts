// SPDX-License-Identifier: GPL-3.0-or-later
// El authentik de desarrollo (desarrollo/authentik.ts y desarrollo/authentik/mae-web.yaml): los
// códigos TOTP (RFC 6238), los secretos (por la entrada estándar, nunca en argumentos) y las decisiones
// del blueprint, cada una fijada aquí con su porqué. Lo que hace cada una contra authentik de verdad
// lo prueban pruebas/navegador/entorno/oidc-*.spec.ts (npm run test:navegador:oidc).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  AKADMIN,
  anadirUsuarios,
  buscadosPorBlueprint,
  codigoTotp,
  configuracionDemonio,
  configurar,
  emisor,
  GRUPO_APLICACION,
  GRUPO_DEMONIO,
  guionArranque,
  guionClienteLector,
  guionGrupo,
  guionUsuarios,
  leerGrupo,
  CLIENTE_LECTOR,
  IMAGEN_AUTHENTIK,
  pasoTotp,
  puertosBlueprint,
  TOPE_SESION_S,
  type Trabajador,
  USUARIOS,
  PLAZO_ARRANQUE_MS,
} from "../../desarrollo/authentik.ts";

const SECRETO = "A".repeat(43);
const BLUEPRINT = readFileSync(
  new URL("../../desarrollo/authentik/mae-web.yaml", import.meta.url),
  "utf8",
);
const DAEMON_TOML = readFileSync(
  new URL("../../desarrollo/demonio/daemon.toml", import.meta.url),
  "utf8",
);
const COMPOSE = readFileSync(
  new URL("../../desarrollo/compose.authentik.yml", import.meta.url),
  "utf8",
);

/** La entrada del blueprint con ese «id:» (hasta la siguiente entrada). */
function entrada(id: string): string {
  const i = BLUEPRINT.indexOf(`    id: ${id}\n`);
  if (i < 0) throw new Error(`no está la entrada ${id}`);
  const desde = BLUEPRINT.lastIndexOf("\n  - model:", i);
  const hasta = BLUEPRINT.indexOf("\n  - model:", i);
  return BLUEPRINT.slice(desde, hasta < 0 ? undefined : hasta + 1);
}

describe("TOTP (RFC 6238)", () => {
  // RFC 6238, apéndice B: la semilla de SHA-1 es «12345678901234567890» en ASCII; en T = 59 s (paso
  // 1) da 94287082 con 8 cifras, así que 287082 con las 6 de authentik.
  const SEMILLA = Buffer.from("12345678901234567890", "ascii").toString("hex");
  it("los vectores del RFC, con 6 cifras", () => {
    expect(codigoTotp(SEMILLA, pasoTotp(59_000))).toBe("287082");
    expect(codigoTotp(SEMILLA, pasoTotp(1_111_111_109_000))).toBe("081804");
    expect(codigoTotp(SEMILLA, pasoTotp(1_234_567_890_000))).toBe("005924");
    expect(codigoTotp(SEMILLA, pasoTotp(2_000_000_000_000))).toBe("279037");
  });
  it("pasos de 30 s", () => {
    expect(pasoTotp(29_999)).toBe(0);
    expect(pasoTotp(30_000)).toBe(1);
  });
});

describe("los secretos de los usuarios de prueba", () => {
  it("van dentro del guion de ak shell (por la entrada estándar), y solo con caracteres que no escapan del literal", () => {
    const g = guionUsuarios({ usuario1: { contrasena: "abc_-1", totp: "00ff" } });
    expect(g).toContain(`json.loads('{"usuario1":{"contrasena":"abc_-1","totp":"00ff"}}')`);
    expect(() => guionUsuarios({ usuario1: { contrasena: "a'b", totp: "00" } })).toThrow(
      /caracteres/,
    );
    expect(() => guionUsuarios({ usuario1: { contrasena: "a\\b", totp: "00" } })).toThrow(
      /caracteres/,
    );
  });
  it("y cierra la configuración inicial de authentik (akadmin sin contraseña la deja abierta)", () => {
    const g = guionUsuarios({});
    expect(g).toContain("a = User.objects.filter(username='akadmin').first()");
    expect(g).toContain("if a is not None and not a.has_usable_password():");
    expect(g).toContain("a.set_password(secrets.token_urlsafe(32))");
    expect(g).toContain("Setup.set(True)");
  });
  it("ak shell lee el guion de la entrada estándar: en los argumentos no va ningún secreto", () => {
    const fuente = readFileSync(new URL("../../desarrollo/authentik.ts", import.meta.url), "utf8");
    expect(
      fuente.match(/"ak",\s*"shell",\s*"-c",\s*"import sys; exec\(sys\.stdin\.read\(\)\)"/g),
    ).toHaveLength(1);
    // Y es la única forma de llamar a ak shell (akShell y configurar pasan por ella).
    expect(fuente.match(/"shell"/g)).toHaveLength(1);
  });
});

describe("los usuarios de prueba que faltan", () => {
  it("se añaden con secretos nuevos; los que ya estaban no se tocan (siguen valiendo en authentik)", () => {
    let n = 0;
    const nuevo = () => ({ contrasena: `c${String(++n)}`, totp: `t${String(n)}` });
    const antes = { usuario1: { contrasena: "vieja", totp: "00" } };
    const r = anadirUsuarios(antes, nuevo);
    expect(r.anadidos).toEqual(USUARIOS.filter((u) => u !== "usuario1"));
    expect(r.todos["usuario1"]).toEqual({ contrasena: "vieja", totp: "00" });
    expect(Object.keys(r.todos).sort()).toEqual([...USUARIOS].sort());
    expect(antes).toEqual({ usuario1: { contrasena: "vieja", totp: "00" } });
    // Con todos, nada.
    expect(anadirUsuarios(r.todos, nuevo).anadidos).toEqual([]);
  });
});

/** El valor de `clave` en las líneas que se añaden a la configuración del demonio (texto TOML). */
function valor(config: string, clave: string): string | undefined {
  const m = config.split("\n").filter((l) => l.startsWith(`${clave} = `));
  if (m.length > 1) throw new Error(`${clave}, más de una vez`);
  return m[0]?.slice(clave.length + 3);
}

describe("la configuración del demonio con el authentik de desarrollo (configuracionDemonio)", () => {
  const arrancar = configuracionDemonio(9476, "arrancar");
  const pruebas = configuracionDemonio(9476, "pruebas");

  it("el JWKS por la red de authentik, con el certificado del escucha como única CA, y el emisor que ve el navegador", () => {
    expect(valor(arrancar, "jwks_url")).toBe('"http://servidor:9000/application/o/mae-web/jwks/"');
    expect(valor(arrancar, "jwks_ca_file")).toBe('"/tls/ws.crt"');
    expect(valor(arrancar, "issuer")).toBe(`"${emisor(9476)}"`);
    expect(valor(configuracionDemonio(9500, "arrancar"), "issuer")).toBe(`"${emisor(9500)}"`);
  });

  it("la puerta de grupo: solo el del demonio, en «groups»; otro que el de la aplicación (si no, usuario3 no probaría nada)", () => {
    expect(valor(arrancar, "groups_claim")).toBe('"groups"');
    expect(valor(arrancar, "allowed_groups")).toBe(`["${GRUPO_DEMONIO}"]`);
    expect(GRUPO_DEMONIO).not.toBe(GRUPO_APLICACION);
    // usuario1 está en los dos; usuario3, solo en el de la aplicación.
    expect(BLUEPRINT).toMatch(
      /username: usuario1\n[\s\S]*?groups:\n {8}- !KeyOf grupo\n {8}- !KeyOf grupo-demonio\n/,
    );
    expect(BLUEPRINT).toMatch(
      /username: usuario3\n[\s\S]*?groups:\n {8}- !KeyOf grupo\n(?! {8}- )/,
    );
    expect(entrada("grupo-demonio")).toContain(`name: ${GRUPO_DEMONIO}\n`);
    expect(entrada("grupo")).toContain(`name: ${GRUPO_APLICACION}\n`);
  });

  it("la vinculación de identidad y /ws con un token del proveedor vinculado, encendidos", () => {
    expect(valor(arrancar, "identity_binding_enabled")).toBe("true");
    expect(valor(arrancar, "ws_accept_bound_idp")).toBe("true");
  });

  it("el tope de una sesión de /ws: 900 s en desarrollo (lo de omisión de MAE); en las pruebas, por encima del aviso para renovar y por debajo de la vida del token", () => {
    expect(valor(arrancar, "ws_max_idp_session_secs")).toBe("900");
    const tope = Number(valor(pruebas, "ws_max_idp_session_secs"));
    expect(tope).toBe(TOPE_SESION_S.pruebas);
    // Con el tope igual o por debajo del aviso, MAE deja /ws apagado.
    const aviso = Number(/^ws_renew_lead_secs = (\d+)$/m.exec(DAEMON_TOML)?.[1]);
    expect(tope).toBeGreaterThan(aviso);
    // Por debajo de la vida del token de acceso, con un margen: si no, el plazo sería el del token y las
    // pruebas no verían el tope.
    const vida = Number(/access_token_validity: minutes=(\d+)\n/.exec(BLUEPRINT)?.[1]) * 60;
    expect(tope + 60).toBeLessThan(vida);
    // Y el resto, igual en los dos.
    expect(pruebas.replace(/ws_max_idp_session_secs = \d+/, "")).toBe(
      arrancar.replace(/ws_max_idp_session_secs = \d+/, ""),
    );
  });

  it("nada más que esas claves, cada una con su porqué (un comentario encima), y se añade a [oauth], la última sección", () => {
    const lineas = arrancar.split("\n").filter((l) => l !== "");
    const claves = lineas.filter((l) => !l.startsWith("#")).map((l) => l.split(" = ")[0]);
    expect(claves).toEqual([
      "jwks_url",
      "jwks_ca_file",
      "issuer",
      "groups_claim",
      "allowed_groups",
      "identity_binding_enabled",
      "ws_accept_bound_idp",
      "ws_max_idp_session_secs",
    ]);
    for (const [i, l] of lineas.entries()) {
      if (!l.startsWith("#")) expect(lineas[i - 1]?.startsWith("#"), l).toBe(true);
    }
    expect(DAEMON_TOML.match(/^\[.*\]$/gm)?.at(-1)).toBe("[oauth]");
    // Ninguna de esas claves está ya en la de la imagen (TOML no admite una clave dos veces).
    for (const c of claves) expect(DAEMON_TOML).not.toMatch(new RegExp(`^${String(c)} =`, "m"));
  });

  it("un puerto que no lo es, no", () => {
    expect(() => configuracionDemonio(0, "arrancar")).toThrow(/puerto/);
    expect(() => configuracionDemonio(70000, "arrancar")).toThrow(/puerto/);
  });
});

describe("el blueprint de desarrollo", () => {
  it("el cliente: público, y solo el código de autorización y la renovación", () => {
    const p = entrada("proveedor");
    expect(p).toMatch(/\n {6}client_type: public\n/);
    expect(p).toMatch(
      /\n {6}grant_types:\n {8}- authorization_code\n {8}- refresh_token\n {6}[a-z]/,
    );
  });
  it("la vuelta: una sola URI exacta (strict), en el bucle local, con el puerto de Vite", () => {
    const p = entrada("proveedor");
    expect(p).toMatch(
      /redirect_uris:\n {8}- matching_mode: strict\n {10}url: !Format\n {12}- "http:\/\/127\.0\.0\.1:%s\/src\/editor\/vuelta\.html"\n {12}- !Env \[MAE_WEB_PUERTO, "5179"\]\n {6}[a-z]/,
    );
  });
  it("la firma: la clave RSA (mae-daemon solo lee RSA del JWKS)", () => {
    expect(entrada("proveedor")).toMatch(
      /\n {6}signing_key:\s+!Find \[authentik_crypto\.certificatekeypair, \[name, "authentik Self-signed Certificate"\]\]\n/,
    );
  });
  it("tokens de acceso cortos (cada conexión y cada renovación pide uno nuevo)", () => {
    expect(entrada("proveedor")).toContain("access_token_validity: minutes=5\n");
  });
  it("la entrada: contraseña solo de la base de authentik (sin contraseñas de aplicación) y TOTP obligatorio", () => {
    expect(entrada("contrasena")).toMatch(
      /backends:\n {8}- authentik\.core\.auth\.InbuiltBackend\n {6}[a-z]/,
    );
    const f = entrada("segundo-factor");
    expect(f).toMatch(/device_classes:\n {8}- totp\n/);
    expect(f).toContain("not_configured_action: deny\n");
    expect(entrada("proveedor")).toContain("authentication_flow: !KeyOf entrar\n");
    // Y el flujo de entrar lleva el segundo factor antes de abrir la sesión.
    expect(BLUEPRINT).toMatch(
      /target: !KeyOf entrar\n {6}stage: !KeyOf segundo-factor\n {6}order: 30\n/,
    );
  });
  it("la aplicación: todas las políticas (el grupo Y el PKCE S256, solo al autorizar)", () => {
    expect(entrada("aplicacion")).toContain("policy_engine_mode: all\n");
    expect(BLUEPRINT).toMatch(/target: !KeyOf aplicacion\n {6}group: !KeyOf grupo\n/);
    expect(BLUEPRINT).toMatch(/target: !KeyOf aplicacion\n {6}policy: !KeyOf pkce-s256\n/);
    const pkce = entrada("pkce-s256");
    expect(pkce).toContain(
      'if "oauth_grant_type" not in request.context:\n            return True',
    );
    expect(pkce).toContain('request.context.get("oauth_code_challenge_method") == "S256"');
    expect(pkce).toContain('bool(request.context.get("oauth_code_challenge"))');
  });
  it("la audiencia del demonio en «aud», con el alcance mae-daemon", () => {
    const a = entrada("alcance-demonio");
    expect(a).toContain("scope_name: mae-daemon\n");
    expect(a).toContain('return {"aud": [provider.client_id, "https://127.0.0.1:9475"]}');
  });
  describe("el lector: un cliente confidencial (ADR-0005, enmienda del 2026-11-21)", () => {
    it("confidencial, y solo el código de autorización y la renovación", () => {
      const p = entrada("proveedor-lector");
      expect(p).toMatch(/\n {6}client_type: confidential\n/);
      expect(p).toContain("client_id: mae-web-lector-desarrollo\n");
      expect(p).toMatch(
        /\n {6}grant_types:\n {8}- authorization_code\n {8}- refresh_token\n {6}[a-z]/,
      );
    });
    it("su secreto no está en el blueprint (llega por ak shell, guionClienteLector)", () => {
      expect(BLUEPRINT).not.toMatch(/^\s*client_secret:/m);
      const g = guionClienteLector(SECRETO);
      expect(g).toContain(
        "p = OAuth2Provider.objects.get(client_id='mae-web-lector-desarrollo', client_type='confidential')",
      );
      expect(g).toContain(`p.client_secret = '${SECRETO}'`);
      for (const malo of ["a'b".padEnd(43, "x"), "A".repeat(42), "A".repeat(42) + "\\"])
        expect(() => guionClienteLector(malo)).toThrow(/forma/);
    });
    it("la vuelta: una sola URI exacta, la del servidor del lector, en https://127.0.0.1", () => {
      expect(entrada("proveedor-lector")).toMatch(
        /redirect_uris:\n {8}- matching_mode: strict\n {10}url: !Format\n {12}- "https:\/\/127\.0\.0\.1:%s\/_\/vuelta"\n {12}- !Env \[MAE_WEB_PUERTO_LECTOR, "9477"\]\n {6}[a-z]/,
      );
    });
    it("la misma entrada (con TOTP), la misma firma RSA y tokens cortos", () => {
      const p = entrada("proveedor-lector");
      expect(p).toContain("authentication_flow: !KeyOf entrar\n");
      expect(p).toMatch(
        /\n {6}signing_key:\s+!Find \[authentik_crypto\.certificatekeypair, \[name, "authentik Self-signed Certificate"\]\]\n/,
      );
      expect(p).toContain("access_token_validity: minutes=5\n");
      expect(p).toContain("sub_mode: hashed_user_id\n");
    });
    it("la aplicación: el grupo Y el PKCE S256", () => {
      expect(entrada("aplicacion-lector")).toContain("policy_engine_mode: all\n");
      expect(BLUEPRINT).toMatch(/target: !KeyOf aplicacion-lector\n {6}group: !KeyOf grupo\n/);
      expect(BLUEPRINT).toMatch(/target: !KeyOf aplicacion-lector\n {6}policy: !KeyOf pkce-s256\n/);
    });
    it("la audiencia, la de su propio demonio (no la del demonio del entorno)", () => {
      expect(entrada("proveedor-lector")).toContain("- !KeyOf alcance-demonio-lector\n");
      expect(entrada("proveedor-lector")).not.toContain("- !KeyOf alcance-demonio\n");
      const a = entrada("alcance-demonio-lector");
      expect(a).toContain("scope_name: mae-daemon\n");
      expect(a).toContain(
        `- 'return {"aud": [provider.client_id, "https://127.0.0.1:%s"]}'\n        - !Env [MAE_WEB_PUERTO_DEMONIO_LECTOR, "9478"]`,
      );
    });
    it("salir vuelve al lector", () => {
      expect(entrada("proveedor-lector")).toContain("invalidation_flow: !KeyOf salir-lector\n");
      expect(entrada("volver-lector")).toMatch(
        /target_static: !Format\n {8}- "https:\/\/127\.0\.0\.1:%s\/_\/"\n {8}- !Env \[MAE_WEB_PUERTO_LECTOR, "9477"\]/,
      );
    });
  });
  it("lo aplica scripts/entorno.sh, no el descubrimiento de authentik", () => {
    expect(BLUEPRINT).toContain('blueprints.goauthentik.io/instantiate: "false"');
  });
});

describe("el compose de authentik", () => {
  it("las imágenes, por digest", () => {
    expect(COMPOSE).toContain(`x-imagen: &imagen ${IMAGEN_AUTHENTIK}\n`);
    expect(IMAGEN_AUTHENTIK).toMatch(
      /^ghcr\.io\/goauthentik\/server:2026\.8\.5@sha256:[0-9a-f]{64}$/,
    );
    expect(COMPOSE).toMatch(/image: postgres:16-alpine@sha256:[0-9a-f]{64}\n/);
  });
  it("los secretos, en ficheros de solo lectura; nunca en el entorno", () => {
    expect(COMPOSE).toContain("AUTHENTIK_SECRET_KEY: file:///run/secrets/authentik/secret_key\n");
    expect(COMPOSE).toContain(
      "AUTHENTIK_POSTGRESQL__PASSWORD: file:///run/secrets/authentik/pg_password\n",
    );
    expect(COMPOSE).toContain("POSTGRES_PASSWORD_FILE: /run/secrets/authentik/pg_password\n");
    expect(COMPOSE).not.toMatch(/BOOTSTRAP_(PASSWORD|TOKEN)|POSTGRES_PASSWORD:/);
  });
  it("la base, solo en la red interna", () => {
    expect(COMPOSE).toMatch(/ {2}interna:\n {4}internal: true\n/);
    expect(COMPOSE).toMatch(/ {2}base:\n[\s\S]*? {4}networks:\n {6}- interna\n {4}mem_limit/);
  });
});

describe("el arranque de authentik, antes de configurarlo", () => {
  const ALCANCE = "authentik_providers_oauth2.scopemapping";
  it("lo que el blueprint busca con !Find (y no crea): el certificado de la firma y los tres alcances", () => {
    expect(buscadosPorBlueprint(BLUEPRINT)).toEqual([
      ["authentik_crypto.certificatekeypair", "name", "authentik Self-signed Certificate"],
      [ALCANCE, "managed", "goauthentik.io/providers/oauth2/scope-openid"],
      [ALCANCE, "managed", "goauthentik.io/providers/oauth2/scope-profile"],
      [ALCANCE, "managed", "goauthentik.io/providers/oauth2/scope-offline_access"],
    ]);
  });
  it("un !Find que no se sabe leer es un error, no un objeto al que no se espera", () => {
    expect(buscadosPorBlueprint("a: !Find [x.y, [name, z]]\n")).toEqual([["x.y", "name", "z"]]);
    expect(() => buscadosPorBlueprint("a: !Find [x.y, [name, !Env [Z, w]]]\n")).toThrow(
      /1 !Find y solo se leen 0/,
    );
  });
  it("el guion espera, mirando la base hasta el plazo, y dice qué falta; solo con caracteres que no escapan del literal", () => {
    const g = guionArranque([AKADMIN], 600);
    expect(g).toContain(`buscados = json.loads('[["authentik_core.user","username","akadmin"]]')`);
    expect(g).toContain("    if not faltan or time.monotonic() - inicio >= 600:");
    expect(g).toContain("    time.sleep(2)");
    expect(g).toContain("print('arranque: ' + json.dumps({'faltan': faltan,");
    expect(() => guionArranque([["a.b", "name", "x'y"]], 600)).toThrow(/caracteres/);
    expect(() => guionArranque([["a.b", "name", "x\\y"]], 600)).toThrow(/caracteres/);
    expect(() => guionArranque([AKADMIN], 0)).toThrow(/plazo/);
  });

  /** Un trabajador de mentira: contesta a la espera con `arranque` y apunta lo que se le pide. */
  function trabajador(arranque: string) {
    const pasos: string[] = [];
    const t: Trabajador = {
      aplicarBlueprint: (puertos) => {
        pasos.push(`blueprint ${JSON.stringify(puertos)}`);
        return Promise.resolve("aplicado");
      },
      shell: (guion) => {
        if (guion.includes("print('arranque: '")) {
          pasos.push(`arranque ${guion}`);
          return Promise.resolve(`{"event": "Loaded app settings"}\narranque: ${arranque}\n`);
        }
        if (guion.includes("OAuth2Provider")) {
          pasos.push("cliente");
          return Promise.resolve(`cliente: ${CLIENTE_LECTOR}\n`);
        }
        pasos.push("usuarios");
        return Promise.resolve(`usuarios: ${[...USUARIOS].sort().join(", ")}\n`);
      },
    };
    return { t, pasos };
  }

  it("configurar espera al arranque (lo del blueprint y akadmin), y después aplica el blueprint y pone los usuarios", async () => {
    // Los puertos, de sus variables (el arnés de mutantes pone MAE_WEB_PUERTO, por ejemplo).
    vi.stubEnv("MAE_WEB_PUERTO", "5101");
    vi.stubEnv("MAE_WEB_PUERTO_LECTOR", "5102");
    vi.stubEnv("MAE_WEB_PUERTO_DEMONIO_LECTOR", "5103");
    const { t, pasos } = trabajador('{"faltan": [], "espera_s": 37}');
    try {
      expect(
        await configurar(
          t,
          () => ({}),
          600_000,
          () => SECRETO,
        ),
      ).toBe(37);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(pasos.map((p) => p.split(" ")[0])).toEqual([
      "arranque",
      "blueprint",
      "usuarios",
      "cliente",
    ]);
    // El blueprint, con los tres puertos que lee (!Env).
    expect(pasos[1]).toBe(
      'blueprint {"MAE_WEB_PUERTO":"5101","MAE_WEB_PUERTO_LECTOR":"5102","MAE_WEB_PUERTO_DEMONIO_LECTOR":"5103"}',
    );
    const espera = pasos[0] ?? "";
    for (const b of [...buscadosPorBlueprint(BLUEPRINT), AKADMIN]) {
      expect(espera).toContain(JSON.stringify(b));
    }
    expect(espera).toContain(">= 600:");
  });
  it("un puerto que no lo es, ni en el blueprint ni en el lector", () => {
    for (const [k, v] of [
      ["MAE_WEB_PUERTO", "0"],
      ["MAE_WEB_PUERTO_LECTOR", "70000"],
      ["MAE_WEB_PUERTO_DEMONIO_LECTOR", "9x"],
    ] as const) {
      vi.stubEnv(k, v);
      try {
        expect(() => puertosBlueprint()).toThrow(new RegExp(`${k} no es un puerto`));
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });
  it("si se acaba el plazo y falta algo, configurar falla diciendo qué, y no aplica el blueprint", async () => {
    const falta = [ALCANCE, "managed", "goauthentik.io/providers/oauth2/scope-openid"];
    const { t, pasos } = trabajador(JSON.stringify({ faltan: [falta], espera_s: 600 }));
    await expect(
      configurar(
        t,
        () => ({}),
        600_000,
        () => SECRETO,
      ),
    ).rejects.toThrow(
      /no terminó su arranque en 600 s: faltan authentik_providers_oauth2\.scopemapping managed goauthentik\.io\/providers\/oauth2\/scope-openid/,
    );
    expect(pasos.map((p) => p.split(" ")[0])).toEqual(["arranque"]);
  });
  it("si ak shell no dice cómo acabó la espera, configurar falla y no aplica el blueprint", async () => {
    const { t, pasos } = trabajador("");
    t.shell = () => Promise.resolve("Traceback (most recent call last):\n");
    await expect(
      configurar(
        t,
        () => ({}),
        600_000,
        () => SECRETO,
      ),
    ).rejects.toThrow(/no dijo si authentik/);
    expect(pasos).toEqual([]);
  });
});

describe("el arranque de authentik en el compose", () => {
  it("su comprobación de salud espera al menos PLAZO_ARRANQUE_MS (las migraciones de una base nueva), y mira cada 5 s mientras", () => {
    // La de la imagen (120 s de arranque y tres fallos cada 30 s) se quedaba corta con una base nueva
    // y el puesto cargado (medido: 214 s sin carga), y `up --wait` fallaba al primer arranque.
    const bloque = COMPOSE.slice(COMPOSE.indexOf("x-authentik:"), COMPOSE.indexOf("\nservices:"));
    const arranque = /\n {4}start_period: (\d+)m\n/.exec(bloque);
    expect(arranque, "start_period en minutos en x-authentik").not.toBeNull();
    expect(Number(arranque?.[1]) * 60_000).toBeGreaterThanOrEqual(PLAZO_ARRANQUE_MS);
    expect(bloque).toMatch(/\n {4}start_interval: 5s\n/);
    expect(bloque).toMatch(/\n {4}test: \["CMD", "ak", "healthcheck"\]\n/);
  });
});

describe("cambiar quién está en un grupo de prueba (oidc-revocacion.spec.ts)", () => {
  it("saca o mete al usuario en el grupo, y dice lo que quedó en la base, no lo que se pidió", () => {
    const fuera = guionGrupo("usuario1", GRUPO_DEMONIO, false);
    expect(fuera).toContain("g.users.remove(u)");
    expect(fuera).not.toContain("g.users.add(u)");
    expect(fuera).toContain(`Group.objects.get(name='${GRUPO_DEMONIO}')`);
    expect(fuera).toContain("User.objects.get(username='usuario1', path='mae-web-pruebas')");
    expect(fuera).toContain("g.users.filter(pk=u.pk).exists()");
    const dentro = guionGrupo("usuario1", GRUPO_DEMONIO, true);
    expect(dentro).toContain("g.users.add(u)");
    expect(dentro).not.toContain("g.users.remove(u)");
  });

  it("solo los usuarios y los grupos de prueba: nada más llega al literal de Python", () => {
    expect(() => guionGrupo("akadmin" as never, GRUPO_DEMONIO, false)).toThrow(/usuario de prueba/);
    expect(() => guionGrupo("usuario1", "authentik Admins", true)).toThrow(/grupo de prueba/);
    expect(() => guionGrupo("usuario1", "grupo-prueba-demonio'); import os; ('", true)).toThrow(
      /grupo de prueba/,
    );
    for (const u of USUARIOS) {
      for (const g of [GRUPO_APLICACION, GRUPO_DEMONIO])
        expect(() => guionGrupo(u, g, true)).not.toThrow();
    }
  });

  it("lee lo que quedó solo de su línea; sin ella, null (y ponerEnGrupo falla)", () => {
    expect(leerGrupo("aviso\ngrupo: fuera\n")).toBe("fuera");
    expect(leerGrupo("grupo: dentro")).toBe("dentro");
    expect(leerGrupo("Traceback ...\nDoesNotExist")).toBeNull();
    expect(leerGrupo("el grupo: fuera de servicio")).toBeNull();
  });
});
