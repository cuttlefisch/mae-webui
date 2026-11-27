// SPDX-License-Identifier: GPL-3.0-or-later
// Qué rutas del lector llegan al demonio, y cómo. El servidor
// presenta al demonio el token de la persona: una ruta hecha a mano no puede llevar ese token a otra
// ruta del demonio, ni a otro sitio. Por eso:
// - la ruta en crudo se parte por «/» antes de descodificar nada, y solo valen estas formas:
//   kb/<kb-id>/ (la portada), kb/<kb-id>/<id>, kb/<kb-id>/tags (el índice de etiquetas),
//   kb/<kb-id>/explorer.json (el explorador, MAE #1007: JSON, no HTML),
//   kb/<kb-id>/tags/<etiqueta>, kb/<kb-id>/site/<nombre> (una página que emite un componente del
//   operador, MAE #1013), las hojas de estilo, site-assets/palette-<hex>.css y
//   site-assets/base-<hex>.css (16 cifras: FNV-1a de 64 bits, MAE #988), los guiones,
//   site-assets/router-<hex>.js y site-assets/prepaint-<hex>.js (MAE #1002), y los recursos de los
//   componentes, site-assets/c-<hex>.js y .css (32 cifras, MAE #1013). kb/<kb-id> sin la barra no es
//   ninguna: en un demonio de antes de #988 es su sonda del portador, con el principal dentro;
// - cada tramo se descodifica una vez (UTF-8 estricto) y tiene que caber en lo que acepta el demonio
//   (las mismas reglas que mae_site::address, MAE PR #978);
// - la petición al demonio se arma de nuevo, cada tramo codificado entero como uno solo, sobre el
//   origen de la configuración, y se comprueba antes de mandarla.
// Todo es puro: sin red, sin estado.

export type Ruta =
  | { readonly tipo: "portada"; readonly kb: string }
  | { readonly tipo: "etiquetas"; readonly kb: string }
  | { readonly tipo: "explorador"; readonly kb: string }
  | { readonly tipo: "pagina"; readonly kb: string; readonly id: string }
  | { readonly tipo: "etiqueta"; readonly kb: string; readonly etiqueta: string }
  | { readonly tipo: "sitio"; readonly kb: string; readonly nombre: string }
  | { readonly tipo: "hoja"; readonly nombre: string }
  | { readonly tipo: "componente"; readonly nombre: string };

/** El kb-id que acepta el demonio. */
const KB_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Lo que no puede llevar un id: controles, espacios de Unicode, los de dirección y U+FEFF. */
const FUERA_DE_ID = /[\p{Cc}\p{White_Space}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;
/**
 * Los id que son rutas del demonio, no páginas (MAE shared/site/src/address.rs, RESERVED_IDS; «site»,
 * desde #1013, el tramo de las páginas de los componentes).
 */
const RESERVADOS: ReadonlySet<string> = new Set(["tags", "index.json", "explorer.json", "site"]);
const ID_MAX_BYTES = 512;
/** La clase de las etiquetas de org, con las marcas que combinan; sin normalizar. */
const ETIQUETA = /^[\p{L}\p{M}\p{N}_@#%]{1,64}$/u;
/**
 * Los recursos del sitio del demonio, por su huella (16 cifras hexadecimales): las hojas de estilo
 * (palette y base, MAE #988) y los guiones (router, un módulo, y prepaint, el que pone el modo y la
 * paleta antes de pintar; MAE #1002). Ninguno más: el nombre dice qué es, y lector.ts lo sirve con el
 * tipo de su extensión solo si el demonio dice lo mismo. Las 16 cifras, en minúscula, son las de
 * FNV-1a de 64 bits (MAE shared/site/src/assets.rs, hex16): si MAE cambia la huella, avisa, y esto
 * cambia con la subida del demonio; hasta entonces, otro nombre es la 404.
 */
const HOJA = /^(?:(?:palette|base)-[0-9a-f]{16}\.css|(?:router|prepaint)-[0-9a-f]{16}\.js)$/;
/**
 * Los recursos de los componentes del operador (MAE #1013, daemon/src/site_components.rs, asset_name):
 * c-<las 32 primeras cifras hexadecimales, en minúscula, de su SHA-256>.js o .css. Aparte de HOJA, que
 * son 16: cada forma, exacta.
 */
const COMPONENTE = /^c-[0-9a-f]{32}\.(?:js|css)$/;
/**
 * El nombre de una página de un componente (MAE #1013, manifest.rs: valid_id y segment(n) == n): un
 * tramo de letras y cifras ASCII, «-», «_», «.» o «~», que no sea todo puntos; hasta 512 bytes, como un
 * id. Son todos caracteres sin reservar: el tramo en crudo es ya el nombre, y uno con «%» no es ninguno.
 */
const NOMBRE_SITIO = /^[A-Za-z0-9._~-]{1,512}$/;
/** Un tramo en crudo: ASCII visible, sin «/» (el navegador codifica todo lo demás). */
const CRUDO = /^[\x21-\x2e\x30-\x7e]+$/;

/** Un tramo descodificado una vez, o null si no es UTF-8 válido (sustitutos sueltos incluidos). */
function descodificar(crudo: string): string | null {
  if (!CRUDO.test(crudo)) return null;
  try {
    return decodeURIComponent(crudo);
  } catch {
    return null;
  }
}

export function esKbId(kb: string): boolean {
  return KB_ID.test(kb);
}

/**
 * Si `id` es uno de los reservados como lo compara MAE (address.rs, is_reserved con
 * export_collision_key): en minúsculas ASCII y sin los puntos del final, así que «Site», «TAGS» o
 * «site.» también lo son. Sin expresiones regulares para los puntos: un id largo no cuesta más que su
 * largo.
 */
function esReservado(id: string): boolean {
  let fin = id.length;
  while (fin > 0 && id[fin - 1] === ".") fin--;
  return RESERVADOS.has(id.slice(0, fin).replace(/[A-Z]/g, (c) => c.toLowerCase()));
}

export function esId(id: string): boolean {
  return (
    id !== "" &&
    !/^\.+$/.test(id) &&
    Buffer.byteLength(id, "utf8") <= ID_MAX_BYTES &&
    !esReservado(id) &&
    !FUERA_DE_ID.test(id)
  );
}

/** El nombre de una página de un componente (NOMBRE_SITIO), que no sea todo puntos. */
export function esNombreDeSitio(nombre: string): boolean {
  return NOMBRE_SITIO.test(nombre) && !/^\.+$/.test(nombre);
}

export function esEtiqueta(t: string): boolean {
  return ETIQUETA.test(t);
}

/**
 * La ruta de una petición (su `req.url`), o null si no es ninguna de las que llegan al demonio. La
 * consulta se ignora: no se manda nunca.
 */
export function leerRuta(url: string): Ruta | null {
  const cruda = url.split("?")[0]?.split("#")[0] ?? "";
  const partes = cruda.split("/");
  // partes[0] es lo de antes de la primera «/»: tiene que estar vacío.
  if (partes[0] !== "") return null;
  if (partes.length === 3 && partes[1] === "site-assets") {
    const nombre = partes[2] ?? "";
    if (HOJA.test(nombre)) return { tipo: "hoja", nombre };
    return COMPONENTE.test(nombre) ? { tipo: "componente", nombre } : null;
  }
  if (partes[1] !== "kb") return null;
  if (
    partes.length === 4 &&
    (partes[3] === "" || partes[3] === "tags" || partes[3] === "explorer.json")
  ) {
    const kb = descodificar(partes[2] ?? "");
    if (kb === null || !esKbId(kb)) return null;
    if (partes[3] === "explorer.json") return { tipo: "explorador", kb };
    return partes[3] === "" ? { tipo: "portada", kb } : { tipo: "etiquetas", kb };
  }
  if (partes.length === 4) {
    const kb = descodificar(partes[2] ?? "");
    const id = descodificar(partes[3] ?? "");
    if (kb === null || id === null || !esKbId(kb) || !esId(id)) return null;
    return { tipo: "pagina", kb, id };
  }
  if (partes.length === 5 && partes[3] === "site") {
    const kb = descodificar(partes[2] ?? "");
    // Sin descodificar: NOMBRE_SITIO no deja pasar «%», así que descodificarlo no cambiaría nada.
    const nombre = partes[4] ?? "";
    if (kb === null || !esKbId(kb) || !esNombreDeSitio(nombre)) return null;
    return { tipo: "sitio", kb, nombre };
  }
  if (partes.length === 5 && partes[3] === "tags") {
    const kb = descodificar(partes[2] ?? "");
    const etiqueta = descodificar(partes[4] ?? "");
    if (kb === null || etiqueta === null || !esKbId(kb) || !esEtiqueta(etiqueta)) return null;
    return { tipo: "etiqueta", kb, etiqueta };
  }
  return null;
}

/** Los tramos de la ruta en el demonio, sin codificar. */
function tramos(r: Ruta): string[] {
  switch (r.tipo) {
    case "portada":
      return ["kb", r.kb];
    case "etiquetas":
      return ["kb", r.kb, "tags"];
    case "explorador":
      return ["kb", r.kb, "explorer.json"];
    case "pagina":
      return ["kb", r.kb, r.id];
    case "etiqueta":
      return ["kb", r.kb, "tags", r.etiqueta];
    case "sitio":
      return ["kb", r.kb, "site", r.nombre];
    case "hoja":
    case "componente":
      return ["site-assets", r.nombre];
  }
}

/**
 * La ruta de `r`, cada tramo codificado entero como uno solo: la misma aquí y en el demonio (el lector
 * sirve sus rutas tal cual). La portada lleva la barra del final: /kb/<kb-id>/ (sin ella, no es una
 * ruta del sitio).
 */
export function rutaDelLector(r: Ruta): string {
  return "/" + tramos(r).map(encodeURIComponent).join("/") + (r.tipo === "portada" ? "/" : "");
}

/**
 * La URL de `r` en el demonio de `origen` (un origen http o https de la configuración). Cada tramo va
 * codificado entero como uno solo; lanza si la URL que arma el analizador de URL no es exactamente esa
 * (un tramo «.» o «..», o cualquier normalización), porque entonces no se manda.
 */
export function urlAlDemonio(origen: URL, r: Ruta): URL {
  if (origen.protocol !== "http:" && origen.protocol !== "https:")
    throw new Error("el origen del demonio no es http ni https");
  const ruta = rutaDelLector(r);
  const u = new URL(ruta, origen.origin);
  if (u.origin !== origen.origin || u.pathname !== ruta || u.search !== "" || u.hash !== "")
    throw new Error("la ruta al demonio no es la que se armó");
  const partes = u.pathname.split("/").slice(1);
  if (r.tipo === "portada" && partes.pop() !== "") throw new Error("la portada sin su barra");
  for (const t of partes)
    if (t === "." || t === ".." || t === "") throw new Error("un tramo vacío o de puntos");
  return u;
}
