import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { InvalidRawHtmlError } from "#voltis/modules/View/Errors/InvalidRawHtmlError";
import { TrustedHtmlSource } from "#voltis/modules/View/Enums/TrustedHtmlSource";
import { raw } from "#voltis/modules/View/Helpers/raw";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";

/**
 * `raw()` marks a string as HTML the application trusts, to be written
 * as it is. It takes a string and nothing else, so it can never be
 * handed a template, a number or an object by mistake and turn it into
 * something written unescaped.
 */
describe("raw()", () =>
{
    test("a string becomes trusted HTML holding exactly that string", () =>
    {
        const trusted = raw("<b>x</b>");

        expect(TrustedHtml.isTrustedHtml(trusted)).toBe(true);
        expect(trusted.html).toBe("<b>x</b>");
    });

    test("its HTML is marked as vouched for by the application, so it may be written inside SVG too", () =>
    {
        expect(raw("<b>x</b>").source).toBe(TrustedHtmlSource.VouchedFor);
    });

    test.each([
        ["null", null, "null"],
        ["undefined", undefined, "undefined"],
        ["a number", 5, "number"],
        ["an object", { html: "<b>x</b>" }, "object"],
        ["trusted HTML", raw("<b>x</b>"), "object"],
        ["a function", () => "<b>", "function"],
    ])("%s is refused, naming what it is", (_label, value, kind) =>
    {
        const refusal = FailureCapture.thrown(() => raw(value as unknown as string));

        expect(refusal).toBeInstanceOf(InvalidRawHtmlError);
        expect((refusal as InvalidRawHtmlError).receivedType).toBe(kind);
        expect((refusal as Error).message).toBe(`raw() expects a string, got ${kind}.`);
    });
});
