// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker por dentro (ADR-0004): un proveedor MAE para todo el navegador y un puerto por
// pestaña. Las pestañas no tienen Y.Doc: abren un nodo (reciben su texto y su versión), empujan sus
// cambios con la versión sobre la que los hicieron, y reciben, en orden, todos los cambios aceptados
// de ese nodo (los suyos también: collab los reconoce por su clientID). Lo que ya ha visto toda
// pestaña con el nodo abierto se olvida (Autoridad.recortar).
//
// Sin DOM: lo prueban las pruebas de Node con MessageChannel y el demonio de mentira.
import { ChangeSet } from "@codemirror/state";
import type { CambioSerial, DePestana, DeTrabajador, ModoNodo } from "./mensajes.ts";
import { NodoBloqueado, type NodoCompartido, NodoSoloLectura } from "./nodo.ts";
import type { ProveedorMae } from "./proveedor.ts";

/** Lo que el despacho usa de un MessagePort. */
export interface Puerto {
  postMessage(m: DeTrabajador): void;
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void;
  start(): void;
  close(): void;
}

export interface Configuracion {
  editor: string;
  kb: string;
  url: string;
}

interface Pestana {
  puerto: Puerto;
  /** Si se la rechazó al saludar (otro editor, KB o puente): no se le atiende nada más. */
  rechazada?: string;
  /** Nodos que pidió abrir y aún no tiene (si los cierra antes, no se le dan). */
  abriendo: Set<string>;
  /** Nodo abierto → el objeto del nodo y la versión hasta la que la pestaña lo tiene. */
  nodos: Map<string, { nodo: NodoCompartido; version: number }>;
}

function modoDe(n: NodoCompartido): ModoNodo {
  const parado = n.bloqueado;
  return {
    soloLectura: n.soloLectura,
    ...(parado ? { parado: { motivo: parado.motivo, mensaje: parado.message } } : {}),
  };
}

export class Despachador {
  private readonly crear: (c: Configuracion) => ProveedorMae;
  private config: Configuracion | undefined;
  private proveedor: ProveedorMae | undefined;
  private estado: { estado: string; detalle?: string } = { estado: "conectando" };
  private readonly pestanas = new Set<Pestana>();
  /** Cada objeto de nodo, suscrito una vez (un nodo quitado y vuelto a abrir es otro objeto). */
  private readonly suscritos = new WeakSet<NodoCompartido>();
  private readonly maxCambios: number;

  /**
   * `maxCambios`: lo más que se guarda de un nodo para poner al día a sus pestañas. Una pestaña que se
   * cerró sin decirlo (se colgó o la mató el navegador) dejaría de avanzar y el registro crecería sin
   * fin: pasado el tope se recorta igual, y una pestaña así de atrás recarga.
   */
  constructor(crearProveedor: (c: Configuracion) => ProveedorMae, maxCambios = 10_000) {
    this.crear = crearProveedor;
    this.maxCambios = maxCambios;
  }

  conectar(puerto: Puerto): void {
    const p: Pestana = { puerto, nodos: new Map(), abriendo: new Set() };
    this.pestanas.add(p);
    puerto.addEventListener("message", (e) => {
      try {
        this.atender(p, e.data as DePestana);
      } catch (error) {
        console.error("el SharedWorker no pudo atender un mensaje:", error);
      }
    });
    puerto.start();
  }

  private enviar(p: Pestana, m: DeTrabajador): void {
    try {
      p.puerto.postMessage(m);
    } catch (e) {
      console.error("no se pudo mandar a una pestaña:", e);
    }
  }

  private atender(p: Pestana, m: DePestana): void {
    if (p.rechazada !== undefined && m.t !== "adios") {
      if (m.t === "abrir") this.enviar(p, { t: "no-abierto", nodo: m.nodo, mensaje: p.rechazada });
      return;
    }
    switch (m.t) {
      case "hola": {
        const config = { editor: m.editor, kb: m.kb, url: m.url };
        if (!this.config) {
          this.config = config;
          this.proveedor = this.crear(config);
          this.proveedor.alCambiarEstado((estado, detalle) => {
            this.estado = { estado, ...(detalle === undefined ? {} : { detalle }) };
            for (const q of this.pestanas) {
              if (q.rechazada === undefined) this.enviar(q, { t: "estado", ...this.estado });
            }
          });
        } else if (
          this.config.editor !== config.editor ||
          this.config.kb !== config.kb ||
          this.config.url !== config.url
        ) {
          // Un SharedWorker es de un editor y una KB (su nombre lo dice): otra cosa es un error, y a
          // esa pestaña no se le atiende nada más.
          p.rechazada = "este SharedWorker es de otro editor, otra KB u otro puente";
          this.enviar(p, { t: "estado", estado: "bloqueado", detalle: p.rechazada });
          return;
        }
        this.enviar(p, { t: "estado", ...this.estado });
        return;
      }
      case "abrir":
        p.abriendo.add(m.nodo);
        void this.abrir(p, m.nodo);
        return;
      case "empujar":
        this.empujar(p, m.nodo, m.version, m.cambios);
        return;
      case "traer":
        this.traer(p, m.nodo, m.version);
        return;
      case "visto": {
        const abierto = p.nodos.get(m.nodo);
        if (abierto) {
          abierto.version = m.version;
          this.recortar(abierto.nodo);
        }
        return;
      }
      case "cerrar": {
        const abierto = p.nodos.get(m.nodo);
        p.abriendo.delete(m.nodo);
        p.nodos.delete(m.nodo);
        if (abierto) this.recortar(abierto.nodo);
        return;
      }
      case "adios":
        this.pestanas.delete(p);
        for (const { nodo } of p.nodos.values()) this.recortar(nodo);
        p.puerto.close();
        return;
    }
  }

  private async abrir(p: Pestana, id: string): Promise<void> {
    if (!this.proveedor) {
      this.enviar(p, { t: "no-abierto", nodo: id, mensaje: "falta el saludo (hola)" });
      return;
    }
    try {
      const nodo = await this.proveedor.abrirNodo(id);
      // Lo cerró (o se fue) mientras se abría: no se le da (si no, fijaría para siempre lo que se
      // puede olvidar de ese nodo).
      if (!p.abriendo.delete(id) || !this.pestanas.has(p)) return;
      this.suscribir(id, nodo);
      const version = nodo.autoridad.version;
      p.nodos.set(id, { nodo, version });
      this.enviar(p, {
        t: "abierto",
        nodo: id,
        texto: nodo.autoridad.texto,
        version,
        modo: modoDe(nodo),
      });
    } catch (e) {
      p.abriendo.delete(id);
      this.enviar(p, {
        t: "no-abierto",
        nodo: id,
        mensaje: e instanceof Error ? e.message : String(e),
      });
    }
  }

  private suscribir(id: string, nodo: NodoCompartido): void {
    if (this.suscritos.has(nodo)) return;
    this.suscritos.add(nodo);
    nodo.alCambiar((nuevos) => {
      const desde = nodo.autoridad.version - nuevos.length;
      const cambios: CambioSerial[] = nuevos.map((c) => ({
        changes: c.changes.toJSON() as unknown,
        clientID: c.clientID,
      }));
      for (const q of this.conNodo(id, nodo))
        this.enviar(q, { t: "cambios", nodo: id, desde, cambios });
      this.limitar(nodo);
    });
    nodo.alCambiarModo(() => {
      const modo = modoDe(nodo);
      for (const q of this.conNodo(id, nodo)) this.enviar(q, { t: "modo", nodo: id, modo });
    });
  }

  private conNodo(id: string, nodo: NodoCompartido): Pestana[] {
    return [...this.pestanas].filter((q) => q.nodos.get(id)?.nodo === nodo);
  }

  private empujar(p: Pestana, id: string, version: number, cambios: CambioSerial[]): void {
    const abierto = p.nodos.get(id);
    if (!abierto) {
      this.enviar(p, {
        t: "rechazado",
        nodo: id,
        motivo: "invalido",
        mensaje: "el nodo no está abierto en esta pestaña",
      });
      return;
    }
    const { nodo } = abierto;
    try {
      nodo.empujar(
        version,
        cambios.map((c) => ({ changes: ChangeSet.fromJSON(c.changes), clientID: c.clientID })),
      );
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      // De solo lectura o parado: la pestaña guarda lo suyo y espera a que cambie el modo.
      if (e instanceof NodoSoloLectura || e instanceof NodoBloqueado) {
        this.enviar(p, { t: "rechazado", nodo: id, motivo: "modo", mensaje });
        return;
      }
      // Cualquier otra cosa (sobre un texto que ya se olvidó, un cambio que parte un carácter, uno
      // que no se puede leer) no se aceptará nunca: texto nuevo, y la pestaña dice que lo suyo sin
      // aceptar se perdió. Si no, lo reenviaría con cada tecla y se quedaría atascada.
      this.enviar(p, { t: "rechazado", nodo: id, motivo: "invalido", mensaje });
      this.recargar(p, id, nodo);
    }
  }

  private traer(p: Pestana, id: string, version: number): void {
    const abierto = p.nodos.get(id);
    if (!abierto) return;
    const { nodo } = abierto;
    if (version < nodo.autoridad.versionMinima || version > nodo.autoridad.version) {
      this.recargar(p, id, nodo);
      return;
    }
    const cambios = nodo.autoridad.desde(version).map((c) => ({
      changes: c.changes.toJSON() as unknown,
      clientID: c.clientID,
    }));
    this.enviar(p, { t: "cambios", nodo: id, desde: version, cambios });
  }

  private recargar(p: Pestana, id: string, nodo: NodoCompartido): void {
    this.enviar(p, {
      t: "recargar",
      nodo: id,
      texto: nodo.autoridad.texto,
      version: nodo.autoridad.version,
    });
  }

  /** El tope: pasado `maxCambios`, se olvida lo más viejo aunque alguna pestaña no lo haya visto. */
  private limitar(nodo: NodoCompartido): void {
    const a = nodo.autoridad;
    if (a.version - a.versionMinima > this.maxCambios) a.recortar(a.version - this.maxCambios);
  }

  /** Olvida de un nodo lo que ya tiene toda pestaña que lo tiene abierto. */
  private recortar(nodo: NodoCompartido): void {
    const versiones = [...this.pestanas]
      .flatMap((q) => [...q.nodos.values()])
      .filter((a) => a.nodo === nodo)
      .map((a) => a.version);
    if (versiones.length === 0) return;
    const minima = Math.min(...versiones);
    if (minima > nodo.autoridad.versionMinima && minima <= nodo.autoridad.version) {
      nodo.autoridad.recortar(minima);
    }
  }
}
