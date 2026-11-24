import type { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import type { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";

/**
 * An element a template has opened inside SVG or MathML and not yet
 * closed, as the template compiler tracks it: its name in lower case, its
 * namespace, and whether tags inside it are read as HTML again.
 *
 * `isEnclosing` marks the element of the enclosing template that a
 * template placed inside SVG, MathML or HTML within them sits in. The
 * template may not close it, or leave it by a tag that ends SVG and
 * MathML, since the enclosing template's text after it would then be
 * read by other rules than the ones it was compiled by.
 */
export type OpenElement = {
    readonly name: string;
    readonly namespace: ElementNamespace;
    readonly integrationPoint: IntegrationPoint;
    readonly isEnclosing: boolean;
};
