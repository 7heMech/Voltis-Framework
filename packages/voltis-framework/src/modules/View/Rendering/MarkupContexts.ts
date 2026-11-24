import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

/**
 * The places a template can be compiled for, as the renderer keeps them:
 * the page's own level, where a view's template is read, and a key for
 * each place, so a template placed in two kinds of place is compiled
 * once for each and kept.
 */
export class MarkupContexts
{
    public static readonly displayName: string = "MarkupContexts";

    /** A page's own level: outside SVG, MathML and any `<noscript>`. */
    public static readonly PAGE: MarkupContext = Object.freeze({ enclosingElement: null, insideNoscript: false });

    public static isPage(context: MarkupContext): boolean
    {
        return context.enclosingElement === null && context.insideNoscript === false;
    }

    /**
     * Whether the place is inside SVG or MathML, or inside HTML within
     * one of their integration points.
     */
    public static isInsideForeignContent(context: MarkupContext): boolean
    {
        return context.enclosingElement !== null;
    }

    /**
     * A key that is the same for two places a template is read the same
     * way in. The enclosing element's name counts only for a MathML
     * `<annotation-xml>`, inside which an `<svg>` is read by HTML's
     * rules; for every other element, its namespace and whether it is an
     * integration point decide how what is inside it is read.
     */
    public static keyOf(context: MarkupContext): string
    {
        const enclosingElement = context.enclosingElement;
        const noscriptPart = context.insideNoscript ? "noscript" : "scripted";

        if (enclosingElement === null)
        {
            return `page:${noscriptPart}`;
        }

        const namePart = enclosingElement.name === "annotation-xml" ? "annotation-xml" : "element";

        return `${enclosingElement.namespace}:${enclosingElement.integrationPoint}:${namePart}:${noscriptPart}`;
    }
}
