// SPDX-License-Identifier: GPL-3.0-or-later
// Identidades Ed25519 para hablar con mae-daemon en modo `key` con mTLS: la huella como la calcula MAE
// y un certificado X.509 autofirmado mínimo para el TLS del cliente. El demonio no mira el
// certificado más que por su clave pública (que esté en authorized_keys): ni emisor, ni fechas, ni
// cadena. Solo para el entorno de desarrollo; nunca se despliega.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** El prefijo DER de una SubjectPublicKeyInfo Ed25519 (OID 1.3.101.112), antes de los 32 bytes. */
const PREFIJO_SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** Los 32 bytes de una clave pública Ed25519. */
export function clavePublicaCruda(clave: KeyObject): Buffer {
  const spki = clave.export({ format: "der", type: "spki" });
  if (spki.length !== 44 || !spki.subarray(0, 12).equals(PREFIJO_SPKI_ED25519)) {
    throw new Error("la clave no es Ed25519");
  }
  return spki.subarray(12);
}

/** La huella de MAE: "SHA256:" y la base64 sin relleno del sha256 de los 32 bytes de la clave. */
export function huella(crudos: Buffer): string {
  if (crudos.length !== 32)
    throw new Error(`una clave Ed25519 tiene 32 bytes, no ${String(crudos.length)}`);
  return `SHA256:${createHash("sha256").update(crudos).digest("base64").replace(/=+$/, "")}`;
}

/** La línea de authorized_keys de MAE: "mae-ed25519 <base64> <etiqueta>". */
export function lineaAutorizada(crudos: Buffer, etiqueta: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(etiqueta)) throw new Error(`etiqueta no válida: ${etiqueta}`);
  return `mae-ed25519 ${crudos.toString("base64")} ${etiqueta}`;
}

export interface Identidad {
  etiqueta: string;
  /** PKCS#8 en PEM. */
  clave: string;
  /** X.509 autofirmado en PEM. */
  certificado: string;
  huella: string;
  linea: string;
}

/**
 * El número de serie: 16 bytes positivos y sin ceros de relleno a la izquierda (DER los prohíbe y
 * OpenSSL rechaza el certificado). El primer byte queda entre 0x40 y 0x7f.
 */
export function numeroDeSerie(aleatorio: Buffer): Buffer {
  if (aleatorio.length !== 16) throw new Error("el número de serie lleva 16 bytes");
  const serie = Buffer.from(aleatorio);
  serie[0] = ((serie[0] ?? 0) & 0x3f) | 0x40;
  return serie;
}

export function crearIdentidad(
  etiqueta: string,
  ahora: Date = new Date(),
  aleatorio: Buffer = randomBytes(16),
): Identidad {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const crudos = clavePublicaCruda(publicKey);
  const der = certificadoAutofirmado(
    etiqueta,
    privateKey,
    publicKey,
    ahora,
    numeroDeSerie(aleatorio),
  );
  return {
    etiqueta,
    clave: privateKey.export({ format: "pem", type: "pkcs8" }),
    certificado: pem("CERTIFICATE", der),
    huella: huella(crudos),
    linea: lineaAutorizada(crudos, etiqueta),
  };
}

// DER, lo justo para un certificado v3 (aquí sin extensiones; el del escucha WebSocket del entorno,
// desarrollo/tls-ws.ts, usa lo mismo con las suyas).
export function tlv(etiqueta: number, contenido: Buffer): Buffer {
  const n = contenido.length;
  const largo =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  if (n > 0xffff) throw new Error("DER: contenido demasiado largo");
  return Buffer.concat([Buffer.from([etiqueta]), largo, contenido]);
}
export const secuencia = (...partes: Buffer[]): Buffer => tlv(0x30, Buffer.concat(partes));
const ED25519 = secuencia(Buffer.from("06032b6570", "hex"));

export function nombre(cn: string): Buffer {
  const atributo = secuencia(Buffer.from("0603550403", "hex"), tlv(0x0c, Buffer.from(cn, "utf8")));
  return secuencia(tlv(0x31, atributo));
}

export function hora(d: Date): Buffer {
  // RFC 5280: UTCTime (AAMMDDhhmmssZ) hasta 2049; GeneralizedTime (AAAAMMDDhhmmssZ) desde 2050.
  const s = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(s.slice(2), "latin1"))
    : tlv(0x18, Buffer.from(s, "latin1"));
}

function certificadoAutofirmado(
  cn: string,
  privada: KeyObject,
  publica: KeyObject,
  ahora: Date,
  serie: Buffer,
): Buffer {
  const desde = new Date(ahora.getTime() - 24 * 3600 * 1000);
  const hasta = new Date(ahora.getTime() + 3650 * 24 * 3600 * 1000);
  const tbs = secuencia(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // versión v3
    tlv(0x02, serie),
    ED25519,
    nombre(cn),
    secuencia(hora(desde), hora(hasta)),
    nombre(cn),
    publica.export({ format: "der", type: "spki" }),
  );
  const firma = sign(null, tbs, privada);
  return secuencia(tbs, ED25519, tlv(0x03, Buffer.concat([Buffer.from([0]), firma])));
}

export function pem(tipo: string, der: Buffer): string {
  const b64 = der
    .toString("base64")
    .replace(/(.{64})/g, "$1\n")
    .replace(/\n$/, "");
  return `-----BEGIN ${tipo}-----\n${b64}\n-----END ${tipo}-----\n`;
}
