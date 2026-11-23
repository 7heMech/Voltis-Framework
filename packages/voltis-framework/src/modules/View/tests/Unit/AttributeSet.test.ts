import { beforeAll, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ScriptedViewRenderContext } from "@voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { AttributeSet } from "@voltis/modules/View/AttributeSet";
import { InvalidAttributeNameError } from "@voltis/modules/View/Errors/InvalidAttributeNameError";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * A set of attributes is how a view writes attributes that are there
 * only some of the time. Its names are checked when it is made, so an
 * event handler or a style can never be written through one, and a URL
 * among its values is checked as one in a template is. Only a set made
 * by `attributes()` is ever written: an object shaped like one is not.
 */
const renderer = new ViewRenderer(new HtmlSanitiser());

function refusalOf(attributeMap: unknown): InvalidAttributeNameError
{
    const failure = FailureCapture.thrown(() => AttributeSet.fromMap(attributeMap as Record<string, string>));

    if ((failure instanceof InvalidAttributeNameError) === false)
    {
        throw new Error(`Expected an InvalidAttributeNameError, and fromMap() gave ${String(failure)}.`);
    }

    return failure;
}

describe("AttributeSet", () =>
{
    // A blocked URL is logged, so the logger must be there to write to.
    beforeAll(() =>
    {
        ensureTestLoggerBootstrapped();
    });

    test("its entries keep the names and values given, in order, and are frozen", () =>
    {
        const attributeSet = AttributeSet.fromMap({ "data-id": 7, "aria-label": "x", "xlink:href": "/a", hidden: true });

        expect(attributeSet.entries.map((entry) => [entry.name, entry.value])).toEqual([["data-id", 7], ["aria-label", "x"], ["xlink:href", "/a"], ["hidden", true]]);
        expect(Object.isFrozen(attributeSet)).toBe(true);
        expect(Object.isFrozen(attributeSet.entries)).toBe(true);
    });

    test.each([
        ["an event handler", "onclick", "runs an event-handler attribute as script"],
        ["an event handler in capitals", "ONLOAD", "runs an event-handler attribute as script"],
        ["style", "style", "reads a style attribute as CSS"],
        ["srcset", "srcset", "holds several URLs"],
        ["srcdoc", "srcdoc", "reads its value as a page of HTML"],
        ["a name with a space", "data x", "A name starts with a letter"],
        ["a name with a quote", "a\"b", "A name starts with a letter"],
        ["a name with an equals sign", "a=b", "A name starts with a letter"],
        ["a name starting with a digit", "1a", "A name starts with a letter"],
        ["an empty name", "", "A name starts with a letter"],
        ["a name with a > that would end the tag", "a>", "A name starts with a letter"],
    ])("%s is refused as a name, by its reason", (_label, name, phrase) =>
    {
        const refusal = refusalOf({ [name]: "x" });

        expect(refusal.attributeName).toBe(name);
        expect(refusal.message).toContain(phrase);
    });

    test.each([
        ["null", null],
        ["an array", [["id", "x"]]],
        ["text", "id=x"],
    ])("%s in place of an object of attributes is refused", (_label, attributeMap) =>
    {
        expect(refusalOf(attributeMap).message).toContain("It takes an object of attribute names");
    });

    test("a URL among its values is checked as one in a template is, and a blocked one is replaced", () =>
    {
        const written = renderer.render(html`<a ${ AttributeSet.fromMap({ href: "javascript:alert(1)", "data-x": "javascript:ok" }) }>x</a>`);

        expect(written).toBe("<a  href=\"about:invalid\" data-x=\"javascript:ok\">x</a>");
    });

    test("isAttributeSet() knows a set made by fromMap(), and refuses a plain object or a copy shaped like one", () =>
    {
        const attributeSet = AttributeSet.fromMap({ id: "x" });

        expect(AttributeSet.isAttributeSet(attributeSet)).toBe(true);
        expect(AttributeSet.isAttributeSet({ entries: [{ name: "onclick", value: "x" }] })).toBe(false);
        expect(AttributeSet.isAttributeSet({ ...attributeSet })).toBe(false);
        expect(AttributeSet.isAttributeSet(JSON.parse(JSON.stringify(attributeSet)))).toBe(false);
    });

    test("a value of a set written in a template is escaped by its place", () =>
    {
        const written = renderer.renderWithContext(html`<p ${ AttributeSet.fromMap({ title: "\"><script>" }) }>x</p>`, new ScriptedViewRenderContext());

        expect(written).toBe("<p  title=\"&quot;&gt;&lt;script&gt;\">x</p>");
    });
});
