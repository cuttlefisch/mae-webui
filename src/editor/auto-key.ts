// SPDX-License-Identifier: GPL-3.0-or-later
// La clave sola (ADR-0017, enmienda del 2026-12-14): quien edita no pulsa «Create my key». Cuando el
// demonio dice que la cuenta no tiene clave vinculada (identity_not_bound), la KB lleva a la página de
// la clave con «auto=1», y la página la crea, la guarda en este dispositivo y la vincula sola, con el
// mismo paso que el botón; después vuelve a la KB, como con el botón.
//
// Lo que lo frena, cerrado:
// - Solo si el demonio lo dijo (la página: acceso «sin-vincular»): nunca porque aún no se sepa. Una
//   cuenta con clave vinculada en otro navegador no llega aquí (su entrada no es identity_not_bound).
// - Una vez por visita a la página, y una vez por pestaña y KB desde la KB (sessionStorage): si falla,
//   queda el botón de siempre y el aviso «Termina de preparar tu cuenta», nunca un bucle. Sin
//   sessionStorage (privado, bloqueado), se da por intentado: el aviso, no la ida.
// - Una pestaña a la vez (Web Locks, sin esperar): otra pestaña que llegue a lo mismo no crea otra.
//
// Puro (salvo lo de sessionStorage, que se pasa): lo prueba pruebas/unidad/auto-key.test.ts.

/** La consulta que pide a la página de la clave que la cree sola. */
export const AUTO_PARAM = "auto";

/** El nombre del cerrojo (Web Locks) con el que una sola pestaña crea la clave a la vez. */
export const AUTO_LOCK = "mae-web-clave-auto";

/** Lo que mira la página de la clave para crearla sola. */
export interface AutoKeyState {
  /** Llegó con «auto=1». */
  requested: boolean;
  /** Ya lo intentó en esta visita. */
  started: boolean;
  /** La fase de la página (clave-vista.ts): solo en «sin-clave». */
  phase: string;
  /** La conexión con el demonio para la KB: solo «sin-vincular» (identity_not_bound). */
  access: "sin-vincular" | "dentro" | "sustituida" | undefined;
  /** El botón se podría pulsar: hay sesión, vinculador y dispositivo, y nada en curso. */
  canCreate: boolean;
  /**
   * Las claves de la cuenta guardadas en este dispositivo (undefined: aún no se sabe). Solo con
   * ninguna: una que haya, aunque el demonio diga que no hay vinculada, pudo vincularla otra pestaña
   * hace un momento, o quedó de una vinculación sin respuesta (podría ser la buena).
   */
  deviceKeys: number | undefined;
}

/** Si la página de la clave la crea sola ahora. */
export function shouldAutoCreate(s: AutoKeyState): boolean {
  return (
    s.requested &&
    !s.started &&
    s.phase === "sin-clave" &&
    s.access === "sin-vincular" &&
    s.deviceKeys === 0 &&
    s.canCreate
  );
}

/** Cuánto espera la página a MAE para comprobarlo; después, el botón. */
export const PAGE_CHECK_MS = 15_000;

/** `p`, o null si no llega en `ms` (sin dejar nada pendiente que importe: el resultado se ignora). */
export function withinMs<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((ok) => {
    const t = setTimeout(() => {
      ok(null);
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        ok(v);
      },
      () => {
        clearTimeout(t);
        ok(null);
      },
    );
  });
}

/**
 * Lo que contestó kb/query.capabilities, para la clave sola: si la KB es de solo lectura, «refused» si el
 * demonio no se lo dice a quien pregunta (a quien no tiene clave vinculada no le contesta nada de una
 * KB: la misma negativa que la de una KB que no existe), o null si no se sabe (un fallo, a
 * destiempo, una forma que no se entiende).
 */
export type CapsAnswer = { readOnly: boolean } | "refused" | null;

/** Las negativas de MAE que quieren decir «no se lo digo a quien pregunta», no «falló». */
export const REFUSED_KINDS: ReadonlySet<string> = new Set(["not_member", "identity_not_bound"]);

/** Lo que se sabe, en cada página, para decidir si la clave se crea sola. */
export interface AutoKeyFacts {
  /** kb/query.my_kbs de quien entró; undefined o null: no se sabe. */
  kbs: readonly { kb_id: string; via?: string }[] | null | undefined;
  caps: CapsAnswer;
  /** Si el editor firma en esta KB (/_/yo, «firmar»; sin «firmar», en todas); null: no se sabe. */
  signs: boolean | null;
}

/**
 * LA regla de la clave sola, la misma en la KB (para ir a la página de la clave) y en la página (para
 * crearla), hecha solo de lo que puede saber quien aún no tiene clave vinculada (si la página
 * pidiera una respuesta de capabilities que MAE no da a quien no es miembro, y la clave nunca se creaba
 * sola):
 * - sin la lista de KB, no (no se sabe si lee por un grupo del directorio);
 * - a quien lee la KB por un grupo del directorio, nunca (no le hace falta, y vincularla le
 *   dejaría esperando un alta que no llega en lugar de leer);
 * - sin respuesta cierta de capabilities, no; si dice que es de solo lectura, no (no hay nada que
 *   firmar); si la niega a quien pregunta, no se sabe si es de solo lectura, y sigue;
 * - y solo en una KB en la que el editor firma (MAE_WEB_FIRMAR_KBS): la que pide una clave para editar.
 *   Una clave es de la persona, no de la KB: crearla de más no da acceso a nada, solo una vinculación.
 *
 * A quien aún no tiene clave, MAE le niega siempre capabilities: para esa persona, la de solo lectura
 * no se mira nunca, y lo que de verdad decide es la firma. Una KB de solo lectura en
 * MAE_WEB_FIRMAR_KBS le crearía y vincularía una clave (sin acceso a nada): no se configura así.
 * Si algo no contesta a tiempo (PAGE_CHECK_MS), no en esta carga de la página; en la siguiente, otra vez.
 */
export function autoKeyAllowed(f: AutoKeyFacts, kb: string): boolean {
  if (f.kbs === undefined || f.kbs === null) return false;
  if (f.kbs.find((k) => k.kb_id === kb)?.via === "directory") return false;
  if (f.caps === null) return false;
  if (f.caps !== "refused" && f.caps.readOnly) return false;
  return f.signs === true;
}

/** Lo que reúne cada página para autoKeyAllowed: tres preguntas, cada una con su plazo. */
export interface AutoKeySources {
  kbs: () => Promise<readonly { kb_id: string; via?: string }[]>;
  caps: (kb: string) => Promise<CapsAnswer>;
  signs: (kb: string) => Promise<boolean | null>;
}

/**
 * El primer valor de una suscripción (la lista de KB de la KB: conMisKbs), y se da de baja. Vale
 * también si `subscribe` llama antes de volver (ya lo tenía): entonces la baja va después.
 */
export function firstValue<T>(subscribe: (on: (v: T) => void) => () => unknown): Promise<T> {
  return new Promise((ok) => {
    const st: { done: boolean; off?: () => unknown } = { done: false };
    st.off = subscribe((v) => {
      if (st.done) return;
      st.done = true;
      st.off?.();
      ok(v);
    });
    if (st.done) st.off();
  });
}

/** Las tres respuestas a la vez, cada una a tiempo o null (withinMs). Nunca lanza. */
export async function gatherAutoKeyFacts(
  kb: string,
  s: AutoKeySources,
  ms: number = PAGE_CHECK_MS,
): Promise<AutoKeyFacts> {
  const [kbs, caps, signs] = await Promise.all([
    withinMs(s.kbs(), ms),
    withinMs(s.caps(kb), ms),
    withinMs(s.signs(kb), ms),
  ]);
  return { kbs, caps, signs };
}

/** La dirección de la página de la clave (con su consulta), pidiéndole que la cree sola. */
export function withAuto(keyPageUrl: string): string {
  const sep = keyPageUrl.includes("?") ? "&" : "?";
  return `${keyPageUrl}${sep}${AUTO_PARAM}=1`;
}

/** La consulta sin «auto» (para quitarlo de la dirección en seguida), y si estaba. */
export function takeAuto(search: string): { requested: boolean; search: string } {
  const q = new URLSearchParams(search);
  const requested = q.get(AUTO_PARAM) === "1";
  q.delete(AUTO_PARAM);
  const rest = q.toString();
  return { requested, search: rest === "" ? "" : `?${rest}` };
}

/** Lo que mira la KB para ir a crearla sola, en lugar de poner «Termina de preparar tu cuenta». */
export interface AutoKeyRedirect {
  /** Se pondría el aviso (directory-reader.ts, showsKeyNotice): el demonio dijo identity_not_bound. */
  notice: boolean;
  /** autoKeyAllowed con lo que reunió la KB; undefined mientras no lo ha reunido. */
  allowed: boolean | undefined;
}

/** Si la KB puede ir a crearla sola (la vez por pestaña, aparte: claimAutoAttempt). */
export function autoKeyReady(s: AutoKeyRedirect): boolean {
  return s.notice && s.allowed === true;
}

/**
 * Lo que hace la KB: nada (sin aviso), ir a crearla sola (lista, y la primera vez en esta pestaña:
 * `claim`, que solo se llama entonces) o el aviso de siempre.
 */
export function accountNoticeAction(
  s: AutoKeyRedirect,
  claim: () => boolean,
): "none" | "redirect" | "notice" {
  if (!s.notice) return "none";
  return autoKeyReady(s) && claim() ? "redirect" : "notice";
}

/** La marca, por pestaña, de que desde esta KB ya se fue una vez a crearla sola. */
export const attemptKey = (kb: string): string => `${AUTO_LOCK}:${kb}`;

/** Lo que hace falta de sessionStorage (puede lanzar). */
export interface TabStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/**
 * Si la KB va a la página de la clave a crearla sola (y lo apunta), o pone el aviso de siempre. Solo
 * la primera vez por pestaña y KB; sin almacén, o si falla, el aviso.
 */
export function claimAutoAttempt(store: () => TabStore, kb: string): boolean {
  try {
    const s = store();
    if (s.getItem(attemptKey(kb)) !== null) return false;
    s.setItem(attemptKey(kb), "1");
    return s.getItem(attemptKey(kb)) === "1";
  } catch {
    return false;
  }
}
