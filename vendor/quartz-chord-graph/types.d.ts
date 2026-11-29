/**
 * Colour themes for the chord graph. Colour is assigned by ROLE, not by folder:
 * one muted ink for every note, one accent for the current note and its chords,
 * a second hue for the current note's neighbours. Folders are told apart by the
 * gaps, arcs and labels on the ring. (bilingual-kb-export arrived at this after
 * its seven gruvbox hues failed as a categorical palette; see its html_graph.rs.)
 *
 * What each role must meet, and test/themes.test.ts checks:
 * - ink, accent and neighbour: >= 3:1 against the theme's own page surface AND
 *   Quartz's default one (the graph may sit on either), and apart from each
 *   other (OKLab ΔE >= 15); accent and neighbour within the validator's
 *   chroma and lightness bands.
 * - visited: the band is drawn on a wedge, never on the page, and never on the
 *   current note, so >= 3:1 against ink and neighbour.
 * - edge: chords at rest are recessive context, deliberately below 3:1; the
 *   chords that carry meaning (the current and hovered notes') are drawn in
 *   accent and ink.
 * ink, accent and neighbour were also run through the dataviz skill's palette
 * validator (validate_palette.js, --pairs all) for colour-blind separation;
 * those results are recorded per theme below. The ink is a deliberate neutral,
 * so the validator's lightness band and chroma floor do not apply to it.
 */
interface Colors {
    /** Every note at rest. */
    ink: string;
    /** The current note and its chords. */
    accent: string;
    /** The current note's neighbours. */
    neighbour: string;
    /** The inner band that marks a visited note. */
    visited: string;
    /** Chords at rest. */
    edge: string;
}
declare const THEMES: {
    /**
     * Gruvbox (the default), as in bilingual-kb-export, with three values refined
     * to pass the validator. Measured 2026-10-30:
     * - light neighbour: gruvbox blue #458588 reads grey (OKLCH C 0.066 < 0.10), so
     *   #2f7aa8, the same family with enough chroma;
     * - dark accent/neighbour: bright_orange #fe8019 and bright_blue #83a598 sit above
     *   the dark lightness band (L 0.731 / 0.693 > 0.67) and the blue reads grey
     *   (C 0.042), so #e07114 and #389ec1: gruvbox's hues, L 0.665 / 0.655.
     * - visited: bg2 #d5c4a1 / #504945 fall below 3:1 on the neighbour blue
     *   (2.74 / 2.87), so light1 #ebdbb2 (3.42) and bg0_s #32302f (4.27).
     * Validator results (ink, accent, neighbour): light worst CVD ΔE 13.8, normal
     * 23.6; dark worst CVD ΔE 20.7, normal 26.0.
     */
    gruvbox: {
        light: {
            ink: string;
            accent: string;
            neighbour: string;
            visited: string;
            edge: string;
        };
        dark: {
            ink: string;
            accent: string;
            neighbour: string;
            visited: string;
            edge: string;
        };
        surface: {
            light: string;
            dark: string;
        };
    };
    /**
     * Neutral light/dark, on Quartz's default palette: ink and greys are Quartz's
     * own (darkgray, lightgray, gray); burnt orange and blue are the CVD-safe pair.
     * Validator results (ink, accent, neighbour): light worst CVD ΔE 9.8, normal
     * 17.7; dark worst CVD ΔE 22.4, normal 26.4.
     */
    standard: {
        light: {
            ink: string;
            accent: string;
            neighbour: string;
            visited: string;
            edge: string;
        };
        dark: {
            ink: string;
            accent: string;
            neighbour: string;
            visited: string;
            edge: string;
        };
        surface: {
            light: string;
            dark: string;
        };
    };
};
type ThemeName = keyof typeof THEMES;

interface ChordGraphOptions {
    /**
     * The view a page opens on: "chord" (one ring of notes, the default),
     * "sunburst" (the folder tree as concentric rings, links bundled through the
     * centre) or "balloon" (a chord ring per folder, laid out as a tree). The
     * hierarchical views never redraw as the reader moves: they zoom and pan.
     */
    layout?: "chord" | "sunburst" | "balloon";
    /**
     * The views the in-page switch offers. Default: only `layout`, so no switch
     * and no change for a site that upgrades; list two or more to offer it, e.g.
     * ["chord", "sunburst", "balloon"]. The default `layout` is always among them.
     */
    layouts?: Array<"chord" | "sunburst" | "balloon">;
    /**
     * Sunburst only: "top-inside" (top-level folders innermost, each level
     * further out) or "leaves-inside" (every note on the innermost ring, next to
     * the links, as in Holten's radial edge bundling; top level outermost).
     */
    orientation?: "top-inside" | "leaves-inside";
    /**
     * Sunburst only: the orientations the reader can flip between with a button
     * on the drawing. Default: only `orientation`, so no button; list both,
     * ["top-inside", "leaves-inside"], to offer it. Needs the sunburst among the
     * views; the reader's choice is remembered like the view.
     */
    orientations?: Array<"top-inside" | "leaves-inside">;
    /**
     * The current page's «Estás aquí» ("You are here") marker: "pin" (the default: a
     * pin on the note, its title in a label above or below it, or in the nearest
     * empty space with a leader line) or "none" (no marker; the page is named like
     * the others). "callout" and "radial" were removed: the build stops with an error.
     */
    hereMarker?: "pin" | "none";
    /**
     * A switch in the expanded view, beside «Nombres», with which the reader shows or
     * hides the pin (shown at first); the choice is remembered like the view. Default
     * false: no switch. Not with hereMarker "none". Replaces `hereMarkers`, which was
     * removed: setting it stops the build with an error.
     */
    hereToggle?: boolean;
    /**
     * Leave notes off the ring whose slug starts with any of these prefixes,
     * e.g. ["tags/"] for tag listing pages.
     */
    excludePrefixes?: string[];
    /** Pull of each chord toward the centre: 0 straight, 1 through the centre. */
    chordPull?: number;
    /** Remember visited notes in localStorage and mark them on the ring. */
    markVisited?: boolean;
    /** Empty slots between folders on the ring, so each folder reads as an arc. */
    groupGap?: number;
    /**
     * From this many notes on, chords that do not touch the current or hovered
     * note fade almost out, so that note's own links stand out.
     */
    denseFrom?: number;
    /**
     * Colour theme: "gruvbox" (the default; gruvbox refined for accessibility) or
     * "standard" (neutral, on Quartz's default palette). See src/themes.ts.
     */
    theme?: ThemeName;
    /**
     * Per-role overrides on top of the theme, for light and dark mode: ink (every
     * note), accent (the current note and its chords), neighbour (its neighbours),
     * visited (the visited band), edge (chords at rest). Hex colours only;
     * anything else is ignored. Validate a custom palette before using it.
     */
    colors?: {
        light?: Partial<Colors>;
        dark?: Partial<Colors>;
    };
}
declare const defaultOptions: Required<ChordGraphOptions>;

export { type ChordGraphOptions, defaultOptions };
