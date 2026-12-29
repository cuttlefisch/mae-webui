// SPDX-License-Identifier: GPL-3.0-or-later
// Los adjuntos de un nodo (ADR-115 de MAE: el campo attachments de kb/query.get), una entrada más de
// la composición: cada enlace [[attachment:NOMBRE]] del texto se resuelve con ellos. La vista previa,
// la lectura y la vista publicada los sacan de aquí (las mismas entradas, la misma función).
//
// La imagen la pide el navegador a este servidor, en /_/kb/<kb>/blobs/<sha256>
// (src/servicio/bff/pasarela-revisiones.ts), que la trae del demonio con el token de quien lee; la
// url que da el demonio (/kb/<kb>/blobs/<sha256>, la de su escucha HTTPS) no se usa: el navegador no
// habla con el demonio, y así el destino lo forman solo la KB que se compone y una huella con su
// forma. Nunca se pone una imagen en la página como data: (ni en el texto de un nodo).
import type { AttachmentState } from "mae-org";
import { esKbId } from "../comun/ids.ts";

/** Un adjunto del nodo, como lo da kb/query.get (lo que se usa de él). */
export interface Adjunto {
  /** El NOMBRE de [[attachment:NOMBRE]]. */
  name: string;
  /** sha-256 en hexadecimal, en minúsculas. */
  sha256: string;
  /** El tipo que sacó el demonio de los bytes (los olfatea al subirlos). */
  media_type: string;
}

/** Los adjuntos de un nodo y la KB de la que son: el destino de cada imagen depende de las dos. */
export interface Adjuntos {
  kb: string;
  lista: readonly Adjunto[];
}

/** La huella de un adjunto: sha-256 en hexadecimal, en minúsculas (la ruta del servidor no admite otra). */
export const HUELLA_ADJUNTO = /^[0-9a-f]{64}$/;
/**
 * Los tipos que se ven como imagen: los que guarda el demonio (ADR-115, D3a), que los olfatea y los
 * limpia. Un adjunto de otro tipo (un PDF) no se resuelve: sale «unsupported».
 */
export const TIPOS_IMAGEN: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
]);
/**
 * Los tipos que se resuelven en un enlace de descarga (las descargas de una página): mae-org
 * pinta <a href> con su nombre, y el servidor lo da como descarga (Content-Disposition: attachment),
 * con los mismos bytes, solo si sus primeros bytes son los de un PDF.
 */
export const DOWNLOAD_TYPES: ReadonlySet<string> = new Set(["application/pdf"]);
/** El prefijo de un destino de [[attachment:…]] en links[].target de mae-org. */
const PREFIJO = "attachment:";

/** La ruta de una imagen de la KB `kb`, en este servidor. */
export function rutaDeAdjunto(kb: string, sha256: string): string {
  if (!esKbId(kb)) throw new RangeError("un kb-id sin su forma");
  if (!HUELLA_ADJUNTO.test(sha256)) throw new RangeError("una huella sin su forma");
  return `/_/kb/${kb}/blobs/${sha256}`;
}

/**
 * Los adjuntos de una respuesta de kb/query.get (su `attachments`): los que tienen nombre, huella y
 * tipo con su forma; lo demás se deja fuera, como hace el lector tolerante del demonio. null si `kb`
 * no tiene la forma de un kb-id (no hay ruta posible para sus imágenes).
 */
export function adjuntosDe(kb: string, valor: unknown): Adjuntos | null {
  if (!esKbId(kb)) return null;
  const lista: Adjunto[] = [];
  if (Array.isArray(valor)) {
    for (const a of valor as unknown[]) {
      if (typeof a !== "object" || a === null) continue;
      const { name, sha256, media_type } = a as Record<string, unknown>;
      if (typeof name !== "string" || name === "") continue;
      if (typeof sha256 !== "string" || !HUELLA_ADJUNTO.test(sha256)) continue;
      if (typeof media_type !== "string") continue;
      lista.push({ name, sha256, media_type: media_type.toLowerCase() });
    }
  }
  return { kb, lista };
}

/**
 * El mapa de adjuntos de mae-org (resolver.attachments) para los destinos `destinos` del texto
 * (links[].target de su semántica): un [[attachment:NOMBRE]] del nodo que es una imagen o un PDF
 * (DOWNLOAD_TYPES), «resolved» con su ruta en este servidor; uno de otro tipo, «unsupported»; uno que el nodo no tiene,
 * «missing». Los demás destinos (file:, id:…) no entran: se componen como siempre.
 */
export function mapaDeAdjuntos(
  adjuntos: Adjuntos,
  destinos: Iterable<string>,
): Record<string, AttachmentState> {
  const porNombre = new Map(adjuntos.lista.map((a) => [a.name, a]));
  const mapa: Record<string, AttachmentState> = {};
  for (const destino of destinos) {
    if (!destino.startsWith(PREFIJO)) continue;
    const a = porNombre.get(destino.slice(PREFIJO.length));
    if (a === undefined) mapa[destino] = { state: "missing" };
    else if (!TIPOS_IMAGEN.has(a.media_type) && !DOWNLOAD_TYPES.has(a.media_type))
      mapa[destino] = { state: "unsupported" };
    else
      mapa[destino] = {
        state: "resolved",
        url: rutaDeAdjunto(adjuntos.kb, a.sha256),
        media_type: a.media_type,
      };
  }
  return mapa;
}
