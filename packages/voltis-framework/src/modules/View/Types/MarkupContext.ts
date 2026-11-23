import type { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import type { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";

/**
 * The place a template's text is read from, which decides how a browser
 * reads it. A template is compiled for the place it is written in: a
 * view's template at a page's own level, and one placed between the
 * tags of another template for the place that `${…}` sits in.
 *
 * - `enclosingElement` is the element the text sits in when that element
 *   is inside SVG or MathML, or is HTML inside one of their integration
 *   points; `null` at a page's own level, where every element is HTML.
 * - `insideNoscript` is whether a browser with scripting on reads the
 *   text as the raw content of a `<noscript>`.
 */
export type MarkupContext = {
    readonly enclosingElement: {
        readonly name: string;
        readonly namespace: ElementNamespace;
        readonly integrationPoint: IntegrationPoint;
    } | null;
    readonly insideNoscript: boolean;
};
