// SPDX-License-Identifier: GPL-3.0-or-later
// La vinculación de identidad del demonio, de mentira (POST /identity/challenge e /identity/bind de
// MAE, ADR-098 enmienda 1), para las pruebas de la página de la clave sin demonio: da el reto con
// el texto canónico de MAE (mae_crypto::identity_challenge::challenge_text, campo a campo) y comprueba
// la prueba como el demonio (oauth_binding.rs, check_proof): de un solo uso, para el emisor, el sujeto
// y la audiencia del reto, la huella de la clave, y la firma Ed25519 sobre el texto exacto.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

export const DOMINIO = "mae-identity-binding-v1";

/** El texto canónico de un reto (el orden y la forma de MAE). */
export function textoDeReto(c: {
  iss: string;
  sub: string;
  aud: string;
  fingerprint: string;
  nonce: string;
  expires_at: number;
}): string {
  const q = (s: string) => JSON.stringify(s);
  return (
    `{"domain":${q(DOMINIO)},"iss":${q(c.iss)},"sub":${q(c.sub)},"aud":${q(c.aud)},` +
    `"fingerprint":${q(c.fingerprint)},"nonce":${q(c.nonce)},"expires_at":${String(c.expires_at)}}`
  );
}

/** La huella de MAE de una clave pública en base64. */
export function huellaDe(publica: string): string {
  const crudos = Buffer.from(publica, "base64");
  return `SHA256:${createHash("sha256").update(crudos).digest("base64").replace(/=+$/, "")}`;
}

const PREFIJO_SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** Si `firma` (base64) es la de la clave pública `publica` (base64, 32 bytes) sobre `texto`. */
export function firmaValida(publica: string, texto: string, firma: string): boolean {
  const crudos = Buffer.from(publica, "base64");
  if (crudos.length !== 32) return false;
  const clave = createPublicKey({
    key: Buffer.concat([PREFIJO_SPKI_ED25519, crudos]),
    format: "der",
    type: "spki",
  });
  return verify(null, Buffer.from(texto, "utf8"), clave, Buffer.from(firma, "base64"));
}

export interface Negativa {
  estado: number;
  cuerpo: Record<string, unknown>;
}

/**
 * El demonio de mentira para una cuenta (`iss`, `sub`) y un demonio (`aud`). `retoDado` deja cambiar
 * lo que dice el reto (un demonio malicioso); `vinculadas`, las vinculaciones hechas.
 */
export class DemonioDeVinculacion {
  readonly iss: string;
  readonly sub: string;
  readonly aud: string;
  /** Lo que dice el reto que se da, si no es lo de la cuenta (un reto malicioso). */
  retoDado: Partial<{ iss: string; sub: string; aud: string; fingerprint: string }> = {};
  /** Los segundos de vida del reto (300, como MAE por omisión). */
  vida = 300;
  readonly vinculadas = new Map<string, string>();
  readonly presentadas: Record<string, unknown>[] = [];
  private readonly pendientes = new Map<string, { texto: string; fingerprint: string }>();

  constructor(iss: string, sub: string, aud: string) {
    this.iss = iss;
    this.sub = sub;
    this.aud = aud;
  }

  /** POST /identity/challenge {fingerprint}: la respuesta de MAE, o su negativa. */
  reto(fingerprint: string): Record<string, unknown> {
    const nonce = randomBytes(32).toString("base64url");
    const texto = textoDeReto({
      iss: this.retoDado.iss ?? this.iss,
      sub: this.retoDado.sub ?? this.sub,
      aud: this.retoDado.aud ?? this.aud,
      fingerprint: this.retoDado.fingerprint ?? fingerprint,
      nonce,
      expires_at: Math.floor(Date.now() / 1000) + this.vida,
    });
    this.pendientes.set(nonce, { texto, fingerprint: this.retoDado.fingerprint ?? fingerprint });
    return { challenge_id: nonce, challenge: texto, expires_in: this.vida };
  }

  /** POST /identity/bind: lo que contestaría MAE (200, o la negativa con su kind). */
  vincular(cuerpo: Record<string, unknown>): Negativa {
    this.presentadas.push(cuerpo);
    const id = String(cuerpo["challenge_id"]);
    const p = this.pendientes.get(id);
    this.pendientes.delete(id);
    const no = (estado: number, error: string, kind: string, extra = {}) => ({
      estado,
      cuerpo: { error, kind, error_description: "texto libre del demonio", ...extra },
    });
    if (p === undefined) return no(403, "access_denied", "challenge_invalid");
    const publica = String(cuerpo["public_key"]);
    if (huellaDe(publica) !== p.fingerprint) return no(403, "access_denied", "proof_invalid");
    if (!firmaValida(publica, p.texto, String(cuerpo["signature"]))) {
      return no(403, "access_denied", "proof_invalid");
    }
    const clave = `${this.iss} ${this.sub}`;
    if (this.vinculadas.has(clave)) {
      return no(409, "conflict", "binding_conflict", { field: "subject" });
    }
    this.vinculadas.set(clave, p.fingerprint);
    return {
      estado: 200,
      cuerpo: { principal: p.fingerprint, kind: "agent", bound_by: "proof" },
    };
  }
}
