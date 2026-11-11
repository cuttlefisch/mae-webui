// SPDX-License-Identifier: GPL-3.0-or-later
// Cliente del Worker de mae-org: cada petición lleva un identificador y su promesa se resuelve con
// la respuesta de ese identificador, lleguen en el orden que lleguen. Si el Worker falla o se
// termina, las peticiones pendientes se rechazan y las nuevas se rechazan en el acto: ninguna
// promesa se queda colgada para siempre.
import type { Composicion, EntradaComposicion } from "./componer";
import type { ElementoFormato } from "./formato";
import type { Peticion, Respuesta, Tocado } from "./protocolo";
import type { Decoracion, Resaltado } from "./resaltado";

type SinId<T> = T extends unknown ? Omit<T, "id"> : never;

type Pendiente = {
  resolver: (r: Composicion | Decoracion[] | ElementoFormato[] | Resaltado | null) => void;
  rechazar: (e: Error) => void;
};

/** Lo que el cliente usa de un Worker (así las pruebas pueden darle uno de mentira). */
export type PuertoWorker = Pick<Worker, "addEventListener" | "postMessage" | "terminate">;

export class ClienteMaeOrg {
  private siguiente = 1;
  private readonly pendientes = new Map<number, Pendiente>();
  private muerto: Error | undefined;
  private readonly worker: PuertoWorker;

  constructor(worker: PuertoWorker) {
    this.worker = worker;
    worker.addEventListener("message", (evento: MessageEvent<Respuesta>) => {
      const r = evento.data;
      const p = this.pendientes.get(r.id);
      if (!p) return;
      this.pendientes.delete(r.id);
      if (r.ok) p.resolver(r.resultado);
      else p.rechazar(new Error(r.error));
    });
    worker.addEventListener("error", (evento: ErrorEvent) => {
      this.morir(new Error(`el Worker de mae-org falló: ${evento.message}`));
    });
  }

  /** Peticiones enviadas que esperan respuesta. */
  get enCurso(): number {
    return this.pendientes.size;
  }

  private morir(error: Error): void {
    this.muerto ??= error;
    for (const p of this.pendientes.values()) p.rechazar(error);
    this.pendientes.clear();
  }

  private pedir(
    peticion: SinId<Peticion>,
  ): Promise<Composicion | Decoracion[] | ElementoFormato[] | Resaltado | null> {
    if (this.muerto) return Promise.reject(this.muerto);
    const id = this.siguiente++;
    return new Promise((resolver, rechazar) => {
      this.pendientes.set(id, { resolver, rechazar });
      try {
        this.worker.postMessage({ ...peticion, id });
      } catch (e) {
        // Por ejemplo, una entrada que no se puede clonar (DataCloneError).
        this.pendientes.delete(id);
        rechazar(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  componer(entrada: EntradaComposicion): Promise<Composicion> {
    return this.pedir({ op: "componer", entrada }) as Promise<Composicion>;
  }

  resaltar(texto: string): Promise<Decoracion[]> {
    return this.pedir({ op: "resaltar", texto }) as Promise<Decoracion[]>;
  }

  /**
   * El resaltado de un documento que se edita, por sección cuando se puede: `tocado`, lo que
   * cambió desde el texto anterior de ese documento (null: el entero).
   */
  resaltarDocumento(texto: string, documento: string, tocado: Tocado | null): Promise<Resaltado> {
    return this.pedir({ op: "resaltarDocumento", texto, documento, tocado }) as Promise<Resaltado>;
  }

  /** Que el Worker olvide las secciones de un documento que ya no se edita. */
  olvidar(documento: string): Promise<null> {
    return this.pedir({ op: "olvidar", documento }) as Promise<null>;
  }

  /** Los énfasis y encabezados de `texto`, para el formato a la vista. */
  formato(texto: string): Promise<ElementoFormato[]> {
    return this.pedir({ op: "formato", texto }) as Promise<ElementoFormato[]>;
  }

  terminar(): void {
    this.worker.terminate();
    this.morir(new Error("el Worker de mae-org se terminó"));
  }
}
