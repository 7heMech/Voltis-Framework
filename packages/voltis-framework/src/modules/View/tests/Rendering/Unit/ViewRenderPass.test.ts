import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ViewRenderHarness } from "#voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { AttributeSet } from "#voltis/modules/View/AttributeSet";
import { InvalidRenderResultError } from "#voltis/modules/View/Errors/InvalidRenderResultError";
import { UnrenderableValueError } from "#voltis/modules/View/Errors/UnrenderableValueError";
import { ViewNestingError } from "#voltis/modules/View/Errors/ViewNestingError";
import { html } from "#voltis/modules/View/Helpers/html";
import { raw } from "#voltis/modules/View/Helpers/raw";
import { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * A render pass writes each value by the place the compiler gave it:
 * escaped between tags, in a title, a textarea and an attribute; a
 * template, a view, an array or trusted HTML only between tags; a set of
 * attributes only between a tag's attributes. What a place cannot hold
 * is refused, and the refusal never repeats the value, which may be a
 * visitor's. Only a value the framework made can be a template, a view,
 * trusted HTML or a set of attributes: each is marked with a registry
 * symbol, which no JSON and no form input can carry.
 */

let harness: ViewRenderHarness;

async function renderedHtml(template: Template | View<object>): Promise<string>
{
    return (await harness.render(template)).html;
}

function refusalOf(template: Template | View<object>): unknown
{
    return FailureCapture.thrown(() => harness.renderer.render(template));
}

class GreetingView extends View<{ readonly name: string }>
{
    public render(): Template
    {
        return html`<b>${ this.props.name }</b>`;
    }
}

/** A view that returns whatever it is given, for the render-result cases. */
class ReturningView extends View<{ readonly result: unknown }>
{
    public static readonly displayName: string = "ReturningView";

    public render(): Template
    {
        return this.props.result as Template;
    }
}

describe("ViewRenderPass", () =>
{
    beforeEach(() =>
    {
        harness = ViewRenderHarness.install();
    });

    afterEach(() =>
    {
        harness.restore();
    });

    describe("between tags", () =>
    {
        test("text is escaped, so markup in a value shows as text", async () =>
        {
            expect(await renderedHtml(html`<p>${ "<img src=x onerror=alert(1)> & \"quotes\" 'too'" }</p>`))
                .toBe("<p>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot; &#x27;too&#x27;</p>");
        });

        test("numbers and bigints are written as JavaScript writes them, the odd ones included", async () =>
        {
            expect(await renderedHtml(html`${ 3.5 }|${ -0 }|${ Number.NaN }|${ Number.POSITIVE_INFINITY }|${ 10n }`))
                .toBe("3.5|0|NaN|Infinity|10");
        });

        test("null, undefined and false write nothing, so a condition can choose between content and nothing", async () =>
        {
            expect(await renderedHtml(html`<p>${ null }${ undefined }${ false }</p>`)).toBe("<p></p>");
        });

        test("an array writes each item by the same rules, nested arrays and holes included", async () =>
        {
            // A sparse array: its hole is read as undefined, which writes nothing.
            const sparse = ["a", , "b"];

            expect(await renderedHtml(html`${ ["<x>", 1, null, [html`<i>${ "i" }</i>`, ["deep"]], sparse] }`))
                .toBe("&lt;x&gt;1<i>i</i>deepab");
        });

        test("a nested template and a view are rendered in place", async () =>
        {
            expect(await renderedHtml(html`<div>${ html`<span>${ "t" }</span>` }${ new GreetingView({ name: "Ada" }) }</div>`))
                .toBe("<div><span>t</span><b>Ada</b></div>");
        });

        test("trusted HTML from raw() is written as it is", async () =>
        {
            expect(await renderedHtml(html`<div>${ raw("<em>trusted</em>") }</div>`)).toBe("<div><em>trusted</em></div>");
        });

        test("text a type's hazards make odd is written whole: an emoji, a lone surrogate, a NUL and a long string", async () =>
        {
            const longText = "x".repeat(100_000);
            const written = await renderedHtml(html`${ "\u{1F642}" }|${ "\uD800" }|${ "a\x00b" }|${ longText }`);

            expect(written.startsWith("\u{1F642}|\uD800|a\x00b|")).toBe(true);
            expect(written.length).toBe(2 + 1 + 1 + 1 + 3 + 1 + 100_000);
        });
    });

    describe("in a title, a textarea and an attribute, which take text and numbers only", () =>
    {
        test.each([
            ["a title", (value: unknown) => html`<title>${ value }</title>`, "<title>", "</title>"],
            ["a textarea", (value: unknown) => html`<textarea>${ value }</textarea>`, "<textarea>", "</textarea>"],
            ["an attribute", (value: unknown) => html`<p title="${ value }">x</p>`, "<p title=\"", "\">x</p>"],
        ] as const)("text and numbers are escaped in %s, and null writes nothing", async (_place, build, before, after) =>
        {
            expect(await renderedHtml(build("</title>\"'<"))).toBe(`${before}&lt;/title&gt;&quot;&#x27;&lt;${after}`);
            expect(await renderedHtml(build(42))).toBe(`${before}42${after}`);
            expect(await renderedHtml(build(null))).toBe(`${before}${after}`);
        });

        test.each([
            ["a template", html`<b>x</b>`, "Can't write an html template"],
            ["a view", new GreetingView({ name: "a" }), "Can't write a view"],
            ["trusted HTML", raw("<b>x</b>"), "Can't write raw() HTML"],
            ["an array", ["a"], "Can't write an array"],
            ["a set of attributes", AttributeSet.fromMap({ id: "a" }), "Can't write a set of attributes"],
            ["a plain object", { a: 1 }, "Can't render an object"],
            ["true", true, "Got true"],
            ["a function", () => "x", "Got a function"],
            ["a Promise", Promise.resolve("x"), "Got a Promise"],
            ["a symbol", Symbol("s"), "Can't render a symbol"],
        ] as const)("%s is refused in an attribute, by what it is", (_kind, value, found) =>
        {
            const refusal = refusalOf(html`<p title="${ value }">x</p>`);

            expect(refusal).toBeInstanceOf(UnrenderableValueError);
            expect((refusal as UnrenderableValueError).message.startsWith(`${found} in a template near "<p title=\\""`)).toBe(true);
        });

        test("a refused value is described by its kind, and never written into the message", () =>
        {
            const secret = { password: "hunter2-secret" };
            const refusal = refusalOf(html`<title>${ secret }</title>`) as UnrenderableValueError;

            expect(refusal.message).toContain("A <title> and a <textarea> hold text");
            expect(refusal.message).not.toContain("hunter2-secret");
        });
    });

    describe("in a URL attribute, which is checked as one whole URL", () =>
    {
        test("a value is escaped, so a quote or a > in it cannot end the attribute or the tag", async () =>
        {
            expect(await renderedHtml(html`<a href="/search?q=${ "\" onclick=\"alert(1)\"><script>" }">x</a>`))
                .toBe("<a href=\"/search?q=&quot; onclick=&quot;alert(1)&quot;&gt;&lt;script&gt;\">x</a>");
        });

        test("the template's text and the values are judged together, so values that spell a scheme between them are blocked", async () =>
        {
            const rendered = await harness.render(html`<a href="${ "java" }${ "script" }:alert(1)">x</a>`);

            expect(rendered.html).toBe("<a href=\"about:invalid\">x</a>");
            expect(rendered.viewRecords.map((record) => record.context["scheme"])).toEqual(["javascript"]);
        });

        test("a blocked URL's warning names the view and the attribute, and never holds the URL", async () =>
        {
            const rendered = await harness.render(html`<a href="${ "javascript:steal(document.cookie)" }">x</a>`);

            expect(rendered.viewRecords).toHaveLength(1);
            expect(rendered.viewRecords[0]?.context).toEqual({ view: "a template", attribute: "href", scheme: "javascript" });
            expect(JSON.stringify(rendered.viewRecords)).not.toContain("document.cookie");
        });

        test("a URL whose scheme is hidden behind a reference the check cannot read is blocked with its own warning", async () =>
        {
            const rendered = await harness.render(html`<a href="java&scriptlet;${ ":alert(1)" }">x</a>`);

            expect(rendered.html).toBe("<a href=\"about:invalid\">x</a>");
            expect(rendered.viewRecords[0]?.message).toContain("holds a character reference this check does not know");
        });
    });

    describe("between a tag's attributes, which take a set of attributes only", () =>
    {
        test("a set writes each attribute, true as an attribute with no value, and false and null as nothing", async () =>
        {
            const attributes = AttributeSet.fromMap({ id: "<main>", hidden: true, disabled: false, title: null, tabindex: 0 });

            // Each attribute is written with the space before it, so the
            // space the template writes before the value is left out.
            expect(await renderedHtml(html`<div ${ attributes }>x</div>`)).toBe("<div id=\"&lt;main&gt;\" hidden tabindex=\"0\">x</div>");
        });

        test("a set that writes nothing leaves no space behind, whether it is null, empty or holds only absent values", async () =>
        {
            const nothingWritten = AttributeSet.fromMap({ href: null, disabled: false });

            expect(await renderedHtml(html`<a ${ nothingWritten }>x</a>`)).toBe("<a>x</a>");
            expect(await renderedHtml(html`<a ${ AttributeSet.fromMap({}) }>x</a>`)).toBe("<a>x</a>");
            expect(await renderedHtml(html`<a ${ null }>x</a>`)).toBe("<a>x</a>");
        });

        test("between other attributes, only the space just before the set is left out, so the attributes after it keep theirs", async () =>
        {
            const attributes = AttributeSet.fromMap({ id: "main" });
            const nothingWritten = AttributeSet.fromMap({ id: null });

            expect(await renderedHtml(html`<div class="a" ${ attributes } title="t">x</div>`)).toBe("<div class=\"a\" id=\"main\" title=\"t\">x</div>");
            expect(await renderedHtml(html`<div class="a" ${ nothingWritten } title="t">x</div>`)).toBe("<div class=\"a\" title=\"t\">x</div>");
            expect(await renderedHtml(html`<input ${ attributes } />`)).toBe("<input id=\"main\" />");
        });

        test("a set on a line of its own drops the line break and indent before it, and two sets in one tag each write their own space", async () =>
        {
            const first = AttributeSet.fromMap({ id: "main" });
            const second = AttributeSet.fromMap({ hidden: true });

            expect(await renderedHtml(html`<div\n    class="a"\n    ${ first }\n>x</div>`)).toBe("<div\n    class=\"a\" id=\"main\"\n>x</div>");
            expect(await renderedHtml(html`<div ${ first } ${ second }>x</div>`)).toBe("<div id=\"main\" hidden>x</div>");
        });

        test.each([
            ["text", "class=\"x\"", "Can't render a string"],
            ["a plain object shaped like a set", { entries: [{ name: "onclick", value: "x" }] }, "Can't render an object"],
            ["true", true, "Got true"],
        ] as const)("%s is refused there", (_kind, value, found) =>
        {
            const refusal = refusalOf(html`<div ${ value }>x</div>`) as UnrenderableValueError;

            expect(refusal).toBeInstanceOf(UnrenderableValueError);
            expect(refusal.message.startsWith(found)).toBe(true);
            expect(refusal.message).toContain("takes what attributes() returns");
        });
    });

    describe("the marks only the framework's own values carry", () =>
    {
        const brandKeys = [
            "voltis.view.template",
            "voltis.view.trustedHtml",
            "voltis.view.view",
            "voltis.view.attributeSet",
            "voltis.view.stackOutlet",
        ];

        test.each(brandKeys)("an object with the string key %p is a plain object, refused between tags", (brandKey) =>
        {
            const forged = { [brandKey]: true, html: "<script>alert(1)</script>", strings: ["<b>"], values: [], entries: [], name: "head" };
            const refusal = refusalOf(html`<p>${ forged }</p>`) as UnrenderableValueError;

            expect(refusal).toBeInstanceOf(UnrenderableValueError);
            expect(refusal.message.startsWith("Expected text") || refusal.message.includes("Expected text")).toBe(true);
        });

        test("JSON parsed from a request, with each mark spelled as a key, is refused", () =>
        {
            const parsed = PrototypeSafeJson.parse(JSON.stringify(Object.fromEntries(brandKeys.map((key) => [key, true])))) as unknown;

            expect(refusalOf(html`<p>${ parsed }</p>`)).toBeInstanceOf(UnrenderableValueError);
        });

        test("form input bracket-expanded into nested objects is refused", () =>
        {
            const expanded = new BracketKeyExpander().expand([["html", "<script>x</script>"], ["strings[0]", "<b>"], ["voltis.view.trustedHtml", "1"]]);

            expect(refusalOf(html`<p>${ expanded }</p>`)).toBeInstanceOf(UnrenderableValueError);
        });

        test("an object made from Template's prototype, with none of its own marks, is refused", () =>
        {
            const forged = Object.create(Template.prototype) as unknown;

            expect(refusalOf(html`<p>${ forged }</p>`)).toBeInstanceOf(UnrenderableValueError);
        });

        test("a Proxy over a plain object is refused as the object is", () =>
        {
            expect(refusalOf(html`<p>${ new Proxy({ html: "<b>x</b>" }, {}) }</p>`)).toBeInstanceOf(UnrenderableValueError);
        });

        test("an object with own keys named __proto__ and constructor is refused, and changes no prototype", () =>
        {
            const hostile: Record<string, unknown> = { constructor: { prototype: { polluted: true } } };

            Object.defineProperty(hostile, "__proto__", { value: { polluted: true }, enumerable: true });

            expect(refusalOf(html`<p>${ hostile }</p>`)).toBeInstanceOf(UnrenderableValueError);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });
    });

    describe("what a view's render() returns", () =>
    {
        test.each([
            ["null", null, "returned null."],
            ["undefined", undefined, "returned undefined. A view's render() returns an html template, or another view such as a layout. Check that every path through render() returns."],
            ["text", "<p>hi</p>", "returned text."],
            ["a Promise", Promise.resolve(html`<p>x</p>`), "render() cannot be async"],
            ["an array", [html`<p>x</p>`], "Put the array inside a template"],
            ["a number", 5, "returned a number."],
            ["true", true, "returned a boolean."],
            ["a function", () => html`<p>x</p>`, "returned a function."],
            ["a plain object shaped like a template", { strings: ["<p>"], values: [] }, "returned an object."],
            ["trusted HTML", raw("<p>x</p>"), "returned an object."],
        ] as const)("%s is refused, naming the view", (_kind, result, phrase) =>
        {
            const refusal = refusalOf(new ReturningView({ result: result })) as InvalidRenderResultError;

            expect(refusal).toBeInstanceOf(InvalidRenderResultError);
            expect(refusal.code).toBe("view-invalid-render-result");
            expect(refusal.viewName).toBe("ReturningView");
            expect(refusal.message.startsWith("ReturningView.render() returned")).toBe(true);
            expect(refusal.message).toContain(phrase);
        });

        test("text a view returns is never repeated in the message", () =>
        {
            const refusal = refusalOf(new ReturningView({ result: "<script>secret-text</script>" })) as InvalidRenderResultError;

            expect(refusal.message).not.toContain("secret-text");
        });

        test("a view nested in a page that returns something wrong is the one named", () =>
        {
            class PageView extends View
            {
                public static readonly displayName: string = "PageView";

                public render(): Template
                {
                    return html`<main>${ new ReturningView({ result: null }) }</main>`;
                }
            }

            expect((refusalOf(new PageView()) as InvalidRenderResultError).viewName).toBe("ReturningView");
        });
    });

    describe("how deep a page can nest", () =>
    {
        test("a view whose render() returns itself is stopped with ViewNestingError", () =>
        {
            class SelfView extends View
            {
                public static readonly displayName: string = "SelfView";

                public render(): View<object>
                {
                    return this;
                }
            }

            const refusal = refusalOf(new SelfView());

            expect(refusal).toBeInstanceOf(ViewNestingError);
            expect((refusal as ViewNestingError).message).toContain("SelfView.render");
        });

        test("two views that return each other are stopped", () =>
        {
            class PingView extends View
            {
                public render(): View<object>
                {
                    return new PongView();
                }
            }

            class PongView extends View
            {
                public render(): View<object>
                {
                    return new PingView();
                }
            }

            expect(refusalOf(new PingView())).toBeInstanceOf(ViewNestingError);
        });

        test("an array that holds itself is stopped", () =>
        {
            const cycle: unknown[] = ["a"];

            cycle.push(cycle);

            expect(refusalOf(html`<p>${ cycle }</p>`)).toBeInstanceOf(ViewNestingError);
        });

        test("templates nested a hundred deep, honest nesting well under the limit, still render", async () =>
        {
            let nested: Template = html`<i>${ "core" }</i>`;

            for (let depth = 0; depth < 100; depth += 1)
            {
                nested = html`<b>${ nested }</b>`;
            }

            expect(await renderedHtml(nested)).toBe(`${"<b>".repeat(100)}<i>core</i>${"</b>".repeat(100)}`);
        });
    });
});
