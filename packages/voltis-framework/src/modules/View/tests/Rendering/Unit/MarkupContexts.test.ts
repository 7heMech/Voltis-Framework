import { describe, expect, test } from "bun:test";

import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

/**
 * The renderer keeps a template's compiled form for each kind of place
 * it is rendered in, by these keys. Two places a template is read the
 * same way in share a key, so it is compiled once for both; two places
 * it is read differently in never do, or one would be rendered by steps
 * compiled for the other.
 */

function enclosedBy(name: string, namespace: ElementNamespace, integrationPoint: IntegrationPoint, insideNoscript: boolean = false): MarkupContext
{
    return { enclosingElement: { name: name, namespace: namespace, integrationPoint: integrationPoint }, insideNoscript: insideNoscript };
}

describe("MarkupContexts", () =>
{
    test("the page's own level is the only place outside SVG, MathML and a noscript, and cannot be changed", () =>
    {
        expect(MarkupContexts.isPage(MarkupContexts.PAGE)).toBe(true);
        expect(MarkupContexts.isPage({ enclosingElement: null, insideNoscript: true })).toBe(false);
        expect(MarkupContexts.isPage(enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None))).toBe(false);
        expect(Object.isFrozen(MarkupContexts.PAGE)).toBe(true);
    });

    test("a place is inside SVG or MathML whenever an element encloses it, HTML inside an integration point included", () =>
    {
        expect(MarkupContexts.isInsideForeignContent(MarkupContexts.PAGE)).toBe(false);
        expect(MarkupContexts.isInsideForeignContent({ enclosingElement: null, insideNoscript: true })).toBe(false);
        expect(MarkupContexts.isInsideForeignContent(enclosedBy("p", ElementNamespace.Html, IntegrationPoint.None))).toBe(true);
    });

    test("two SVG elements that are not integration points share a key, since what is inside them is read the same way", () =>
    {
        expect(MarkupContexts.keyOf(enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None)))
            .toBe(MarkupContexts.keyOf(enclosedBy("text", ElementNamespace.Svg, IntegrationPoint.None)));
    });

    test("every place read differently has a key of its own", () =>
    {
        const places: readonly MarkupContext[] = [
            MarkupContexts.PAGE,
            { enclosingElement: null, insideNoscript: true },
            enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None),
            enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None, true),
            enclosedBy("title", ElementNamespace.Svg, IntegrationPoint.Html),
            enclosedBy("mrow", ElementNamespace.MathMl, IntegrationPoint.None),
            enclosedBy("mi", ElementNamespace.MathMl, IntegrationPoint.MathMlText),
            enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.None),
            enclosedBy("annotation-xml", ElementNamespace.MathMl, IntegrationPoint.Html),
            enclosedBy("p", ElementNamespace.Html, IntegrationPoint.None),
        ];
        const keys = places.map((place) => MarkupContexts.keyOf(place));

        expect(new Set(keys).size).toBe(places.length);
    });
});
