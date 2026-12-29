// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar, en el SharedWorker (ADR-0017, enmiendas del 2026-11-21 y del 2026-12-04): la
// que firma cada operación de contenido que el editor manda al demonio (signOp de mae-crypto, ADR-036
// de MAE).
//
// - Se abre sola, sin preguntar nada, de la clave guardada en este dispositivo (clave-dispositivo.ts:
//   la semilla cifrada con una clave de WebCrypto no extraíble) cuando hace falta firmar: solo la del
//   principal de session/hello (la cuenta vinculada); un registro de otra huella (otra cuenta en el
//   mismo navegador) no se abre nunca, y la huella de la clave importada se comprueba otra vez.
// - O de su copia (backupOpen), cuando una pestaña manda la copia y la frase (otro navegador): se abre
//   con la instancia de mae-crypto de este SharedWorker, y se guarda envuelta en este dispositivo. La
//   frase no se guarda en ninguna parte.
// - Es la de la sesión: su huella tiene que ser la del principal. Si no, se olvida en el acto.
// - Nunca sale de aquí: hacia las pestañas solo va si está abierta y su huella. No hay ningún mensaje
//   de «firma estos bytes»: solo firma lo que el proveedor de este SharedWorker manda al demonio.
// - Se olvida de la memoria (forget y dispose: la memoria del módulo, a cero) al salir o acabar la
//   sesión, si cambia el principal, tras 15 minutos sin una edición y a las 12 horas de abrirla, aunque
//   se siga editando (los topes de NIST SP 800-63B-4 para AAL3, como criterio). Con el registro del
//   dispositivo, la siguiente edición la vuelve a abrir sola; lo escrito espera sin firmar mientras.
//
// Puro salvo por el reloj y los temporizadores, que se pasan (las pruebas ponen los suyos).
import { aBase64, deBase64 } from "../comun/base64.ts";
import { textoOtraCuenta } from "./textos-clave.ts";
import type {
  ContentOpHeader,
  KeyHandle,
  KeyInfo,
  ManifestOpRequest,
  RollbackOpRequest,
  SignedManifestOp,
  SignedRollbackOp,
} from "mae-crypto";

/** Lo que usa de mae-crypto: abrir la copia o la semilla, exportarla para guardarla, firmar, y olvidar. */
export interface CriptoDeFirma {
  backupOpen(r: { envelope: string; passphrase: string }): KeyInfo;
  importSeed(seed: string): KeyInfo;
  exportSeed(key: KeyHandle): string;
  signOp(r: {
    key: KeyHandle;
    kb_id: string;
    node_id: string;
    base_sv: string;
    epoch: string;
    update: string;
    issued_at?: number;
  }): ContentOpHeader;
  /** Alta o baja de una página en la lista de la KB (maemanifest/v1; mae-crypto 0.4.0). */
  signManifestOp(r: ManifestOpRequest & { key: KeyHandle }): SignedManifestOp;
  signRollbackOp(r: RollbackOpRequest & { key: KeyHandle }): SignedRollbackOp;
  forget(key: KeyHandle): void;
  dispose(): void;
}

/** Un alta o una baja de una página en la lista de la KB, por firmar. */
/** A restore request to sign (ADR-116 of MAE): restore version `seq`, seen with `baseSeq` the latest. */
export interface RollbackToSign {
  kb: string;
  node: string;
  seq: number;
  baseSeq: number;
  epoch: bigint;
}

export interface ManifiestoPorFirmar {
  kb: string;
  nodo: string;
  accion: "add" | "remove";
  /** El título con que se lista (solo el alta). */
  titulo?: string;
  epoca: bigint;
}

/** Sin una edición durante esto, se olvida (ADR-0017, enmienda del 2026-11-21). */
export const INACTIVIDAD_MS = 15 * 60_000;
/** Y a lo más esto después de abrirla, aunque se siga editando. */
export const TOTAL_MS = 12 * 3_600_000;

/** Por qué se olvidó: se dice a las pestañas. */
export type MotivoOlvido =
  | "pedido"
  | "inactividad"
  | "doce-horas"
  | "sesion"
  | "principal"
  | "otra-cuenta"
  /** Se borró del dispositivo (la página de la clave, «Olvidar la clave de este navegador»). */
  | "borrada"
  /** El registro del dispositivo no se pudo abrir (alterado): no se usa. */
  | "ilegible"
  /** MAE la revocó (/ws 4410, key_revoked): se sustituyó, en otro navegador o por un administrador. */
  | "sustituida";

export type EstadoLlavero =
  { abierta: false; motivo?: MotivoOlvido } | { abierta: true; huella: string };

export const MENSAJE_OTRA_CUENTA = "Esta clave no es la de tu cuenta: no se ha abierto.";

/**
 * La copia abre una clave que no es la del principal de la sesión: el mensaje lo dice con las dos
 * huellas (o que aún no se sabe la vinculada) y qué hacer; empieza por MENSAJE_OTRA_CUENTA.
 */
export class OtraCuenta extends Error {
  override readonly name = "OtraCuenta";
  constructor(deLaCopia: string, vinculada: string | undefined) {
    super(textoOtraCuenta(MENSAJE_OTRA_CUENTA, deLaCopia, vinculada));
  }
}

/** Lo que se pide para firmar una operación (lo binario, en base64; la época, como bigint). */
export interface OperacionPorFirmar {
  kb: string;
  nodo: string;
  baseSv: string;
  epoca: bigint;
  update: string;
}

/** La clave guardada en este dispositivo, para el llavero (clave-dispositivo.ts, por encima). */
export interface DispositivoDelLlavero {
  /**
   * La semilla de la clave de huella `huella` (que quien la recibe pone a cero), o undefined si no hay
   * registro. Lanza si lo hay y no se abre (alterado): nunca se usa.
   */
  abrir(huella: string): Promise<Uint8Array | undefined>;
  /** Guarda envuelta la semilla de `huella` para `cuenta` (no toca `semilla`: la pone a cero quien llama). */
  guardar(huella: string, cuenta: string, semilla: Uint8Array): Promise<void>;
}

export interface OpcionesLlavero {
  /** Una instancia nueva de mae-crypto (cada clave abierta, la suya: dispose la vacía entera). */
  cargar: () => Promise<CriptoDeFirma>;
  /** La clave de este dispositivo; sin ella (sin IndexedDB), solo la copia y la frase. */
  dispositivo?: DispositivoDelLlavero;
  /** El principal de la sesión (session/hello): la única clave que se abre del dispositivo. */
  principal?: () => string | undefined;
  ahora?: () => number;
  temporizar?: (f: () => void, ms: number) => unknown;
  cancelar?: (t: unknown) => void;
  inactividadMs?: number;
  totalMs?: number;
}

interface Abierta {
  cripto: CriptoDeFirma;
  info: KeyInfo;
  desde: number;
  ultimaEdicion: number;
}

export class Llavero {
  private abierta: Abierta | undefined;
  private motivo: MotivoOlvido | undefined;
  private temporizador: unknown;
  /** Abrir es asíncrono (cargar mae-crypto): uno a la vez, y olvidar en medio lo anula. */
  private generacion = 0;
  private readonly oyentes = new Set<(e: EstadoLlavero) => void>();
  private readonly ahora: () => number;
  private readonly temporizar: (f: () => void, ms: number) => unknown;
  private readonly cancelar: (t: unknown) => void;
  private readonly inactividadMs: number;
  private readonly totalMs: number;

  private readonly op: OpcionesLlavero;
  /** La apertura del dispositivo en curso (una a la vez). */
  private apertura: Promise<void> | undefined;
  /** El principal para el que se miró y no había registro (hasta que se guarde uno: refrescar). */
  private sinRegistroPara: string | undefined;

  constructor(op: OpcionesLlavero) {
    this.op = op;
    this.ahora = op.ahora ?? (() => Date.now());
    this.temporizar = op.temporizar ?? ((f, ms) => setTimeout(f, ms));
    this.cancelar =
      op.cancelar ??
      ((t) => {
        clearTimeout(t as ReturnType<typeof setTimeout>);
      });
    this.inactividadMs = op.inactividadMs ?? INACTIVIDAD_MS;
    this.totalMs = op.totalMs ?? TOTAL_MS;
  }

  get estado(): EstadoLlavero {
    if (this.abierta) return { abierta: true, huella: this.abierta.info.fingerprint };
    return this.motivo === undefined ? { abierta: false } : { abierta: false, motivo: this.motivo };
  }

  alCambiar(f: (e: EstadoLlavero) => void): () => void {
    this.oyentes.add(f);
    return () => this.oyentes.delete(f);
  }

  /**
   * Abre la copia con la frase y se queda con la clave si es la del principal de la sesión
   * (`principal()`, la huella de session/hello, mirada después de abrirla). Lanza el error de mae-crypto
   * (la frase, la copia) o MENSAJE_OTRA_CUENTA; en los dos casos no queda nada abierto. Abierta, la
   * guarda envuelta en este dispositivo para `cuenta` (la de la sesión cuando se pidió), y da si se
   * guardó: que no se pueda no impide editar.
   */
  async abrir(
    copia: string,
    frase: string,
    principal: () => string | undefined,
    cuenta?: string,
  ): Promise<{ estado: EstadoLlavero; guardada: boolean }> {
    const gen = ++this.generacion;
    // La que hubiera se cierra ya, y se dice: si la nueva no abre, ninguna pestaña cree que sigue.
    if (this.abierta !== undefined) {
      this.olvidarSinAvisar();
      this.motivo = undefined;
      this.avisar();
    }
    const cripto = await this.op.cargar();
    if (gen !== this.generacion) {
      cripto.dispose();
      throw new Error("se olvidó mientras se abría");
    }
    let info: KeyInfo;
    try {
      info = cripto.backupOpen({ envelope: copia, passphrase: frase });
    } catch (e) {
      cripto.dispose();
      throw e;
    }
    // El principal de ahora (session/hello pudo cambiar mientras se cargaba mae-crypto).
    const p = principal();
    if (p === undefined || p === "" || info.fingerprint !== p) {
      try {
        cripto.forget(info.key);
      } finally {
        cripto.dispose();
      }
      this.motivo = "otra-cuenta";
      this.avisar();
      throw new OtraCuenta(info.fingerprint, p === "" ? undefined : p);
    }
    // Su semilla, envuelta en este dispositivo antes de quedársela (exportSeed: el único sitio del
    // SharedWorker que la saca del módulo), y sus bytes a cero en seguida.
    let guardada = false;
    if (this.op.dispositivo !== undefined && cuenta !== undefined) {
      let semilla: Uint8Array | undefined;
      try {
        semilla = deBase64(cripto.exportSeed(info.key));
        await this.op.dispositivo.guardar(info.fingerprint, cuenta, semilla);
        guardada = true;
        this.sinRegistroPara = undefined;
      } catch (e) {
        console.error(
          "no se pudo guardar la clave en este dispositivo:",
          e instanceof Error ? e.name : typeof e,
        );
      } finally {
        semilla?.fill(0);
      }
      // Se olvidó, o se abrió otra, mientras se guardaba: esta no se queda.
      if (gen !== this.generacion) {
        try {
          cripto.forget(info.key);
        } finally {
          cripto.dispose();
        }
        throw new Error("se olvidó mientras se abría");
      }
    }
    this.quedarse(cripto, info);
    return { estado: this.estado, guardada };
  }

  /** Se queda con la clave abierta (y su instancia): cuenta sus topes desde ahora, y lo dice. */
  private quedarse(cripto: CriptoDeFirma, info: KeyInfo): void {
    const t = this.ahora();
    this.abierta = { cripto, info, desde: t, ultimaEdicion: t };
    this.motivo = undefined;
    this.programar();
    this.avisar();
  }

  /**
   * Abre, sin preguntar nada, la clave del principal de la sesión guardada en este dispositivo, si la
   * hay y no hay ninguna abierta. Una a la vez; olvidar mientras tanto la anula. Nunca abre el registro
   * de otra huella, ni se queda una clave cuya huella no es la del principal (al empezar y al acabar).
   * No falla: un registro alterado se dice (motivo «ilegible») y no se usa.
   */
  abrirDelDispositivo(): Promise<void> {
    if (this.abierta !== undefined) return Promise.resolve();
    this.apertura ??= this.abrirDelDispositivoYa().finally(() => {
      this.apertura = undefined;
    });
    return this.apertura;
  }

  private async abrirDelDispositivoYa(): Promise<void> {
    const disp = this.op.dispositivo;
    const p = this.op.principal?.();
    if (disp === undefined || p === undefined || p === "" || this.sinRegistroPara === p) return;
    const gen = this.generacion;
    let semilla: Uint8Array | undefined;
    try {
      semilla = await disp.abrir(p);
    } catch (e) {
      console.error(
        "la clave de este dispositivo no se pudo abrir:",
        e instanceof Error ? e.name : typeof e,
      );
      // No se vuelve a intentar hasta que se guarde otra (refrescar): no se repite en cada edición.
      this.sinRegistroPara = p;
      if (gen === this.generacion && this.abierta === undefined) {
        this.motivo = "ilegible";
        this.avisar();
      }
      return;
    }
    if (semilla === undefined) {
      this.sinRegistroPara = p;
      return;
    }
    try {
      if (this.superada(gen)) return;
      const cripto = await this.op.cargar();
      if (this.superada(gen)) {
        cripto.dispose();
        return;
      }
      let info: KeyInfo;
      try {
        info = cripto.importSeed(aBase64(semilla));
      } catch (e) {
        cripto.dispose();
        console.error(
          "mae-crypto no importó la clave de este dispositivo:",
          e instanceof Error ? e.name : typeof e,
        );
        // Como un registro ilegible: no se vuelve a intentar en cada edición hasta que se guarde otra.
        this.sinRegistroPara = p;
        if (gen === this.generacion && this.abierta === undefined) {
          this.motivo = "ilegible";
          this.avisar();
        }
        return;
      }
      // La de esta huella y del principal de ahora (session/hello pudo cambiar mientras): si no, fuera.
      if (info.fingerprint !== p || this.op.principal?.() !== p) {
        try {
          cripto.forget(info.key);
        } finally {
          cripto.dispose();
        }
        return;
      }
      this.quedarse(cripto, info);
    } finally {
      semilla.fill(0);
    }
  }

  /**
   * Se guardó una clave en este dispositivo (la página de la clave): la próxima firma la busca otra vez
   * (no se recuerda que no había).
   */
  refrescar(): void {
    this.sinRegistroPara = undefined;
  }

  /**
   * MAE revocó la clave de huella `huella` (4410 en la sesión que la usaba): si es la abierta, se
   * olvida. Si ya es otra (la nueva, tras sustituirla), sigue abierta. Sin huella, nada: esa sesión no
   * llegó a usar ninguna.
   */
  revocada(huella: string | undefined): void {
    if (huella !== undefined && this.abierta?.info.fingerprint === huella)
      this.olvidar("sustituida");
  }

  /**
   * La clave de huella `huella` se borró de este dispositivo: si es la abierta, se olvida (la próxima
   * edición pide crear o abrir una).
   */
  borrada(huella: string): void {
    this.sinRegistroPara = undefined;
    if (this.abierta?.info.fingerprint === huella) this.olvidar("borrada");
  }

  /** Una edición de quien escribe (en cualquier pestaña): cuenta para la inactividad. */
  actividad(): void {
    if (!this.abierta) return;
    this.abierta.ultimaEdicion = this.ahora();
  }

  /**
   * La cabecera firmada de la operación, o null si no hay clave abierta (o ya pasó de sus topes: se
   * olvida aquí mismo, sin firmar). Lanza si mae-crypto no la firma (un campo que no vale).
   */
  firmar(o: OperacionPorFirmar): ContentOpHeader | null {
    if (!this.lista()) return null;
    if (!this.abierta) return null;
    const { cripto, info } = this.abierta;
    return cripto.signOp({
      key: info.key,
      kb_id: o.kb,
      node_id: o.nodo,
      base_sv: o.baseSv,
      epoch: o.epoca.toString(),
      update: o.update,
    });
  }

  /**
   * La operación de lista firmada (crear, renombrar o borrar una página), o null si no hay clave
   * abierta. Lanza si mae-crypto no la firma.
   */
  firmarManifiesto(o: ManifiestoPorFirmar): SignedManifestOp | null {
    if (!this.lista()) return null;
    if (!this.abierta) return null;
    const { cripto, info } = this.abierta;
    return cripto.signManifestOp({
      key: info.key,
      kb_id: o.kb,
      node_id: o.nodo,
      action: o.accion,
      ...(o.accion === "add" && o.titulo !== undefined ? { title: o.titulo } : {}),
      epoch: o.epoca.toString(),
    });
  }

  /**
   * Firma la petición de restaurar una versión (mae-crypto signRollbackOp, operaciones 23 y 24): null
   * sin la clave abierta (o caducada). Lo firmado son los parámetros de kb/history.rollback.
   */
  signRollback(o: RollbackToSign): SignedRollbackOp | null {
    if (!this.lista()) return null;
    if (!this.abierta) return null;
    const { cripto, info } = this.abierta;
    return cripto.signRollbackOp({
      key: info.key,
      kb_id: o.kb,
      node_id: o.node,
      seq: o.seq,
      base_seq: o.baseSeq,
      epoch: o.epoch.toString(),
    });
  }

  /** Olvida la clave (si hay una), con su motivo. Nunca falla. */
  olvidar(motivo: MotivoOlvido): void {
    this.generacion++;
    const habia = this.abierta !== undefined;
    this.olvidarSinAvisar();
    if (!habia) return;
    this.motivo = motivo;
    this.avisar();
  }

  /** Si la sesión de session/hello pasa a ser de otro principal: la clave no es la suya. */
  principal(huella: string | undefined): void {
    if (this.abierta && huella !== this.abierta.info.fingerprint) this.olvidar("principal");
  }

  /**
   * Si hay una clave abierta y dentro de sus topes, para firmar ahora. Si no (sin abrir, o pasada de un
   * tope: se olvida aquí mismo), se pide abrirla del dispositivo, y lo que se iba a firmar espera
   * (sale con mandarPendientes, al abrirse).
   */
  /**
   * La apertura `gen` del dispositivo ya no vale: se olvidó o se borró mientras (otra generación), u
   * otra apertura llegó antes. Una función, a propósito: lo cambia otro camino durante un await, cosa
   * que el análisis de flujo de TypeScript no ve.
   */
  private superada(gen: number): boolean {
    return gen !== this.generacion || this.abierta !== undefined;
  }

  private lista(): boolean {
    if (this.abierta !== undefined && !this.caducada()) return true;
    void this.abrirDelDispositivo();
    return false;
  }

  private caducada(): boolean {
    const a = this.abierta;
    if (!a) return true;
    const t = this.ahora();
    if (t - a.desde >= this.totalMs) {
      this.olvidar("doce-horas");
      return true;
    }
    if (t - a.ultimaEdicion >= this.inactividadMs) {
      this.olvidar("inactividad");
      return true;
    }
    return false;
  }

  /** El próximo tope (inactividad o total), comprobado al llegar; si no ha pasado, otra vez. */
  private programar(): void {
    if (this.temporizador !== undefined) this.cancelar(this.temporizador);
    this.temporizador = undefined;
    const a = this.abierta;
    if (!a) return;
    const t = this.ahora();
    const falta = Math.max(
      0,
      Math.min(a.ultimaEdicion + this.inactividadMs, a.desde + this.totalMs) - t,
    );
    this.temporizador = this.temporizar(() => {
      this.temporizador = undefined;
      if (!this.caducada()) this.programar();
    }, falta);
  }

  private olvidarSinAvisar(): void {
    if (this.temporizador !== undefined) this.cancelar(this.temporizador);
    this.temporizador = undefined;
    const a = this.abierta;
    this.abierta = undefined;
    if (!a) return;
    try {
      a.cripto.forget(a.info.key);
    } catch (e) {
      console.error("no se pudo olvidar la clave en mae-crypto:", e instanceof Error ? e.name : e);
    }
    try {
      a.cripto.dispose();
    } catch (e) {
      console.error("no se pudo vaciar mae-crypto:", e instanceof Error ? e.name : e);
    }
  }

  private avisar(): void {
    const e = this.estado;
    for (const f of this.oyentes) {
      try {
        f(e);
      } catch (err) {
        console.error("un oyente del llavero falló:", err);
      }
    }
  }
}
