// SPDX-License-Identifier: GPL-3.0-or-later
// El certificado del escucha HTTPS de mae-daemon en el entorno de desarrollo, el que lleva /ws y
// /ws/ticket (el transporte C, MAE 0.14.151). Autofirmado, ECDSA P-256 con SHA-256 (los navegadores no
// aceptan Ed25519 en TLS) y a nombre de 127.0.0.1 y localhost (subjectAltName), que es donde se
// publica. Los clientes lo fijan: lo tienen como única autoridad (desarrollo/ws.ts). Lo genera
// desarrollo/identidades.ts, con las identidades; nunca va al repositorio ni sale de la máquina.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { hora, nombre, numeroDeSerie, pem, secuencia, tlv } from "../src/demonio/identidad.ts";

/** ecdsa-with-SHA256 (1.2.840.10045.4.3.2), sin parámetros (RFC 5758). */
const ECDSA_SHA256 = secuencia(Buffer.from("06082a8648ce3d040302", "hex"));
/** subjectAltName (2.5.29.17). */
const OID_SAN = Buffer.from("0603551d11", "hex");

/** Las direcciones del certificado: el escucha solo se publica en el bucle local. */
export const IP_CERTIFICADO = [127, 0, 0, 1] as const;
export const DNS_CERTIFICADO = "localhost";

export interface CertificadoTls {
  /** PKCS#8 en PEM. */
  clave: string;
  /** X.509 autofirmado en PEM. */
  certificado: string;
}

/** La extensión subjectAltName: iPAddress [7] y dNSName [2]. */
function nombresAlternativos(): Buffer {
  const nombres = secuencia(
    tlv(0x87, Buffer.from(IP_CERTIFICADO)),
    tlv(0x82, Buffer.from(DNS_CERTIFICADO, "latin1")),
  );
  return secuencia(OID_SAN, tlv(0x04, nombres));
}

export function crearCertificadoTls(
  ahora: Date = new Date(),
  aleatorio: Buffer = randomBytes(16),
): CertificadoTls {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const desde = new Date(ahora.getTime() - 24 * 3600 * 1000);
  const hasta = new Date(ahora.getTime() + 3650 * 24 * 3600 * 1000);
  const cn = "mae-web entorno 127.0.0.1";
  const tbs = secuencia(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // versión v3
    tlv(0x02, numeroDeSerie(aleatorio)),
    ECDSA_SHA256,
    nombre(cn),
    secuencia(hora(desde), hora(hasta)),
    nombre(cn),
    publicKey.export({ format: "der", type: "spki" }),
    tlv(0xa3, secuencia(nombresAlternativos())), // extensiones
  );
  // La firma ECDSA en DER (Ecdsa-Sig-Value), como la pide X.509.
  const firma = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  const der = secuencia(tbs, ECDSA_SHA256, tlv(0x03, Buffer.concat([Buffer.from([0]), firma])));
  return {
    clave: privateKey.export({ format: "pem", type: "pkcs8" }),
    certificado: pem("CERTIFICATE", der),
  };
}
