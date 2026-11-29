import { ChordGraphOptions } from './types.js';

interface GraphEntry {
    slug: string;
    title: string;
    links: string[];
    tags?: string[];
}
/** Keyed by slug: the fields of Quartz's contentIndex that the graph reads. */
type GraphData = Record<string, GraphEntry>;
interface MountOptions {
    data: GraphData | Promise<GraphData>;
    /** The current page's slug. */
    current: string;
    /** Called, instead of Quartz's router, when the reader opens a note. */
    navigate: (slug: string) => void;
    /** The same options the Quartz component takes. */
    options?: ChordGraphOptions;
    /** Picks the strings ("en-US", "es-ES"); by default, document.documentElement.lang. */
    locale?: string;
}
interface GraphHandle {
    /** Draws for another current page, and with new data if given. */
    update(current: string, data?: GraphData | Promise<GraphData>): void;
    /** Stops every listener the graph added, closes its dialog and removes its markup. */
    destroy(): void;
}
declare function mount(el: HTMLElement, o: MountOptions): GraphHandle;

export { ChordGraphOptions, type GraphData, type GraphEntry, type GraphHandle, type MountOptions, mount };
