// SPDX-License-Identifier: GPL-3.0-or-later
// Un proveedor OIDC de mentira para las pruebas de src/editor/oidc.ts (pruebas/unidad/oidc.test.ts y
// transporte-c.test.ts): descubrimiento, autorización, token (código con PKCE, renovación con
// rotación) y revocación, con la cuenta de lo pedido y de lo dado. Los tokens, de
// token-de-prueba.ts: nada que un escáner tome por una clave.
import { createHash } from "node:crypto";
import type { ConfiguracionOidc, PedirOidc } from "../../src/editor/oidc.ts";
import { basica, SesionOidc } from "../../src/editor/oidc.ts";
import { tokenConReclamaciones } from "./token-de-prueba.ts";

export const EMISOR = "https://idp.example/application/o/mae-web/";
export const CLIENTE = "mae-web";
export const AUDIENCIA = "https://mae.example";
export const CONFIG: ConfiguracionOidc = {
  emisor: EMISOR,
  cliente: CLIENTE,
  audienciaDemonio: AUDIENCIA,
  vuelta: "https://mae-web.example/src/editor/vuelta.html",
};

export const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");

export interface Peticion {
  url: string;
  metodo: string;
  campos: Record<string, string>;
  modo?: string;
  cabeceras?: Record<string, string>;
}

/** Cambia las reclamaciones del token de identidad (o del cuerpo) que dará el proveedor. */
export type Retoque = (r: Record<string, unknown>, cuerpo: Record<string, unknown>) => void;

/**
 * Un proveedor OIDC de mentira: descubrimiento, autorización (lo que ve es la URL), token (código con
 * PKCE, y renovación con rotación) y revocación. Lleva la cuenta de lo pedido y de los tokens dados.
 */
export class Proveedor {
  ahora = 1_800_000_000_000;
  peticiones: Peticion[] = [];
  dados: string[] = [];
  /** Los tokens de renovación que valen (cada uno, una vez). */
  renovaciones = new Set<string>();
  revocados: string[] = [];
  codigos = new Map<string, { reto: string; nonce: string }>();
  sub = "sujeto-1";
  amr: string[] | undefined = ["pwd", "mfa"];
  retoque: Retoque | undefined;
  /** Con secreto, el cliente es confidencial: client_secret_basic, y sin client_id en el cuerpo. */
  secreto: string | undefined;
  /** La URI de vuelta registrada (la del editor, salvo que una prueba ponga otra). */
  vuelta = CONFIG.vuelta;
  /** Si el punto de token contesta con un error (y cuál). */
  errorToken: { estado: number; error: string } | undefined;
  /** Mientras exista, el punto de token espera a que se cumpla antes de contestar. */
  retener: Promise<void> | undefined;
  /** Lo mismo, pero antes de mirar el token de renovación (que puede haberse revocado mientras). */
  retenerAntes: Promise<void> | undefined;
  enVuelo = 0;
  maxEnVuelo = 0;
  descubrimiento: Record<string, unknown> = {
    issuer: EMISOR,
    authorization_endpoint: "https://idp.example/application/o/authorize/",
    token_endpoint: "https://idp.example/application/o/token/",
    revocation_endpoint: "https://idp.example/application/o/revoke/",
    end_session_endpoint: "https://idp.example/application/o/mae-web/end-session/",
    code_challenge_methods_supported: ["plain", "S256"],
  };

  /** Lo que haría la autorización con la URL: un código para ese reto y ese nonce. */
  autorizar(url: string): { code: string; state: string } {
    const u = new URL(url);
    const code = `codigo-${String(this.codigos.size + 1)}`;
    this.codigos.set(code, {
      reto: u.searchParams.get("code_challenge") ?? "",
      nonce: u.searchParams.get("nonce") ?? "",
    });
    return { code, state: u.searchParams.get("state") ?? "" };
  }

  private respuesta(nonce: string | undefined): Record<string, unknown> {
    const n = this.dados.length + 1;
    const ahoraS = Math.floor(this.ahora / 1000);
    const id: Record<string, unknown> = {
      iss: EMISOR,
      sub: this.sub,
      aud: [CLIENTE, AUDIENCIA],
      exp: ahoraS + 300,
      iat: ahoraS,
      auth_time: ahoraS,
      ...(this.amr === undefined ? {} : { amr: this.amr }),
      ...(nonce === undefined ? {} : { nonce }),
      name: "Usuario 1",
      preferred_username: "usuario1",
      groups: ["grupo-prueba-editores"],
    };
    const cuerpo: Record<string, unknown> = {
      token_type: "Bearer",
      expires_in: 300,
      access_token: tokenConReclamaciones({ ...id, azp: CLIENTE, n }, `acceso-${String(n)}`),
      refresh_token: `renovacion-${String(n)}`,
    };
    this.retoque?.(id, cuerpo);
    cuerpo["id_token"] = tokenConReclamaciones(id, `identidad-${String(n)}`);
    this.dados.push(cuerpo["access_token"] as string);
    if (typeof cuerpo["refresh_token"] === "string") this.renovaciones.add(cuerpo["refresh_token"]);
    return cuerpo;
  }

  pedir: PedirOidc = async (url, init) => {
    // Como fetch (Fetch, «main fetch»): una petición no-cors con otro redirect que «follow» falla
    // sin salir.
    if (init.mode === "no-cors" && init.redirect !== "follow") {
      throw new TypeError("no-cors exige redirect: follow");
    }
    const campos = Object.fromEntries(new URLSearchParams(init.body ?? ""));
    this.peticiones.push({
      url,
      metodo: init.method,
      campos,
      ...(init.mode === undefined ? {} : { modo: init.mode }),
      ...(init.headers === undefined ? {} : { cabeceras: init.headers }),
    });
    /** Si el cliente se autentica como debe (público: client_id; confidencial: la cabecera). */
    const clienteBien = () =>
      this.secreto === undefined
        ? campos["client_id"] === CLIENTE
        : init.headers?.["Authorization"] === basica(CLIENTE, this.secreto) &&
          campos["client_id"] === undefined;
    const responder = (estado: number, cuerpo: unknown) => ({
      status: estado,
      text: () => Promise.resolve(JSON.stringify(cuerpo)),
    });
    if (url === `${EMISOR}.well-known/openid-configuration`)
      return responder(200, this.descubrimiento);
    if (url.endsWith("/revoke/")) {
      if (!clienteBien()) return responder(401, { error: "invalid_client" });
      this.revocados.push(campos["token"] ?? "");
      this.renovaciones.delete(campos["token"] ?? "");
      return responder(200, {});
    }
    if (!url.endsWith("/token/")) return responder(404, {});
    this.enVuelo++;
    this.maxEnVuelo = Math.max(this.maxEnVuelo, this.enVuelo);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (this.errorToken)
        return responder(this.errorToken.estado, { error: this.errorToken.error });
      if (!clienteBien()) return responder(400, { error: "invalid_client" });
      if (campos["grant_type"] === "authorization_code") {
        const c = this.codigos.get(campos["code"] ?? "");
        this.codigos.delete(campos["code"] ?? "");
        if (!c || campos["redirect_uri"] !== this.vuelta)
          return responder(400, { error: "invalid_grant" });
        if (s256(campos["code_verifier"] ?? "") !== c.reto)
          return responder(400, { error: "invalid_grant" });
        return responder(200, this.respuesta(c.nonce));
      }
      if (campos["grant_type"] === "refresh_token") {
        if (this.retenerAntes) await this.retenerAntes;
        const r = campos["refresh_token"] ?? "";
        if (!this.renovaciones.delete(r)) return responder(400, { error: "invalid_grant" });
        if (this.retener) await this.retener;
        return responder(200, this.respuesta(undefined));
      }
      return responder(400, { error: "unsupported_grant_type" });
    } finally {
      this.enVuelo--;
    }
  };

  sesion(c: ConfiguracionOidc = CONFIG): SesionOidc {
    return new SesionOidc(c, { pedir: this.pedir, ahora: () => this.ahora });
  }
}
