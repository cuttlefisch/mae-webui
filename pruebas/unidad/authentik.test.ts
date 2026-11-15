// SPDX-License-Identifier: GPL-3.0-or-later
// El authentik de desarrollo (desarrollo/authentik.ts y desarrollo/authentik/mae-web.yaml): los
// códigos TOTP (RFC 6238), los secretos (por la entrada estándar, nunca en argumentos) y las decisiones
// del blueprint, cada una fijada aquí con su porqué. Lo que hace cada una contra authentik de verdad
// lo prueba pruebas/navegador/entorno/oidc.spec.ts (npm run test:navegador:oidc).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  codigoTotp,
  guionUsuarios,
  IMAGEN_AUTHENTIK,
  pasoTotp,
} from "../../desarrollo/authentik.ts";

const BLUEPRINT = readFileSync(
  new URL("../../desarrollo/authentik/mae-web.yaml", import.meta.url),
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
    expect(() => guionUsuarios({ usuario1: { contrasena: "a'b", totp: "00" } })).toThrow(/caracteres/);
    expect(() => guionUsuarios({ usuario1: { contrasena: "a\\b", totp: "00" } })).toThrow(/caracteres/);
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
    ).toHaveLength(2);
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
