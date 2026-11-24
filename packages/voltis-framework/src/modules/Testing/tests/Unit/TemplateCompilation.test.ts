import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TemplateCompilation } from "@voltis/modules/Testing/Internal/View/TemplateCompilation";
import { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";

/**
 * The template compiler's suites read a refusal's reason through this
 * helper. One that read any error as a refusal, or a refusal as
 * accepted, would let a case about where a value may sit pass for the
 * wrong reason.
 */

function text(strings: TemplateStringsArray, ..._values: unknown[]): TemplateStringsArray
{
    return strings;
}

describe("TemplateCompilation", () =>
{
    test("a refused template is read as its reason, and one that compiles as accepted", () =>
    {
        expect(TemplateCompilation.refusalReasonOf(text`<p class=${0}>`, "HelperView.render")).toBe(TemplatePositionReason.UnquotedAttribute);
        expect(TemplateCompilation.refusalReasonOf(text`<p class="${0}">`, "HelperView.render")).toBe("accepted");
    });

    test("an error that is not a refusal is passed on, never read as one", async () =>
    {
        // No strings at all, which the compiler fails on with a TypeError
        // of the runtime's own.
        const noStrings = null as unknown as TemplateStringsArray;

        const failure = await FailureCapture.rejection(async () => TemplateCompilation.refusalReasonOf(noStrings, "HelperView.render"), TypeError);

        expect(failure.message).toContain("this.strings.length");
    });

    test("enclosedBy() names the element a slot sits directly inside, outside a noscript unless asked", () =>
    {
        expect(TemplateCompilation.enclosedBy("g", ElementNamespace.Svg, IntegrationPoint.None)).toEqual({
            enclosingElement: { name: "g", namespace: ElementNamespace.Svg, integrationPoint: IntegrationPoint.None },
            insideNoscript: false,
        });
        expect(TemplateCompilation.enclosedBy("p", ElementNamespace.Html, IntegrationPoint.None, true).insideNoscript).toBe(true);
    });
});
