import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScriptedViewRenderContext } from "#voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { ViewRenderHarness } from "#voltis/modules/Testing/Internal/View/ViewRenderHarness";
import { ViewStackReason } from "#voltis/modules/View/Enums/ViewStackReason";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { ViewStackError } from "#voltis/modules/View/Errors/ViewStackError";
import { html } from "#voltis/modules/View/Helpers/html";
import { raw } from "#voltis/modules/View/Helpers/raw";
import type { Template } from "#voltis/modules/View/Template";
import type { TrustedHtml } from "#voltis/modules/View/TrustedHtml";
import { View } from "#voltis/modules/View/View";

/**
 * A layout places a stack, and any view rendered in the same page adds
 * to it, so a component deep in a page's body can add its stylesheet to
 * the page's head. What is pushed is rendered as any template is, is
 * written once however many times it is pushed, and is refused with a
 * named reason wherever it cannot be written safely.
 */

let harness: ViewRenderHarness;

function render(renderable: View<object> | Template): string
{
    return harness.renderer.render(renderable);
}

function stackRefusalOf(renderable: View<object> | Template): ViewStackError
{
    const failure = FailureCapture.thrown(() => render(renderable));

    if ((failure instanceof ViewStackError) === false)
    {
        throw new Error(`Expected a ViewStackError, and the render gave ${String(failure)}.`);
    }

    return failure;
}

/** A layout that places the stacks it is told to, around the body it is given. */
class StackLayout extends View<{ readonly body: unknown; readonly stacks?: readonly string[] }>
{
    public static readonly displayName: string = "StackLayout";

    public render(): Template
    {
        const outlets = (this.props.stacks ?? ["head"]).map((name) => html`<div data-stack="${ name }">${ this.stack(name) }</div>`);

        return html`<head>${ outlets }</head><body>${ this.props.body }</body>`;
    }
}

/** A component that pushes what it is given, to the stack named, from inside its own render. */
class PushingComponent extends View<{ readonly stackName: string; readonly content: unknown }>
{
    public static readonly displayName: string = "PushingComponent";

    public render(): Template
    {
        this.pushTo(this.props.stackName, this.props.content as Template | TrustedHtml);

        return html`<i>component</i>`;
    }
}

function pushing(content: unknown, stackName: string = "head"): PushingComponent
{
    return new PushingComponent({ stackName: stackName, content: content });
}

describe("ViewStacks", () =>
{
    beforeEach(() =>
    {
        harness = ViewRenderHarness.install();
    });

    afterEach(() =>
    {
        harness.restore();
    });

    describe("what a page writes", () =>
    {
        test("a push from a view nested in the body is written where the layout placed the stack", () =>
        {
            const page = new StackLayout({ body: html`<main>${ pushing(html`<link rel="icon" href="/a.ico">`) }</main>` });

            expect(render(page)).toBe("<head><div data-stack=\"head\"><link rel=\"icon\" href=\"/a.ico\"></div></head><body><main><i>component</i></main></body>");
        });

        test("pushes are written in the order they were made, each on a line of its own", () =>
        {
            const page = new StackLayout({ body: [pushing(raw("<a1>")), pushing(raw("<a2>")), pushing(raw("<a3>"))] });

            expect(render(page)).toContain("<div data-stack=\"head\"><a1>\n<a2>\n<a3></div>");
        });

        test("the same content pushed many times is written once, and five thousand pushes of seven pieces write seven", () =>
        {
            const pieces = Array.from({ length: 7 }, (_unused, index) => raw(`<p${index}>`));
            const body = Array.from({ length: 5_000 }, (_unused, index) => pushing(pieces[index % 7]));
            const written = render(new StackLayout({ body: body }));
            const head = written.slice(written.indexOf("<div data-stack=\"head\">"), written.indexOf("</div>"));

            expect(head.split("\n")).toHaveLength(7);
        });

        test("a push made before the place in the page and one made after it are both written there", () =>
        {
            class PushFirstLayout extends View
            {
                public render(): Template
                {
                    this.pushTo("head", raw("<before>"));

                    return html`<head>${ this.stack("head") }</head>${ pushing(raw("<after>")) }`;
                }
            }

            expect(render(new PushFirstLayout())).toBe("<head><before>\n<after></head><i>component</i>");
        });

        test("two stacks are filled apart, and the same piece pushed to both is written in each", () =>
        {
            const page = new StackLayout({
                stacks: ["head", "scripts"],
                body: [pushing(raw("<shared>"), "head"), pushing(raw("<shared>"), "scripts"), pushing(raw("<only-scripts>"), "scripts")],
            });

            expect(render(page)).toContain("<div data-stack=\"head\"><shared></div><div data-stack=\"scripts\"><shared>\n<only-scripts></div>");
        });

        test("a stack placed in a nested template, in an array, and by a layout a page returns are each filled", () =>
        {
            class PageView extends View
            {
                public render(): View<object>
                {
                    return new StackLayout({ body: pushing(raw("<x>")) });
                }
            }

            class NestedPlacement extends View
            {
                public render(): Template
                {
                    return html`<div>${ [html`<span>${ this.stack("head") }</span>`] }</div>${ pushing(raw("<y>")) }`;
                }
            }

            expect(render(new PageView())).toContain("<div data-stack=\"head\"><x></div>");
            expect(render(new NestedPlacement())).toBe("<div><span><y></span></div><i>component</i>");
        });

        test("a stack nothing was pushed to is written as nothing", () =>
        {
            expect(render(new StackLayout({ body: "plain" }))).toBe("<head><div data-stack=\"head\"></div></head><body>plain</body>");
        });

        test("a stack named __proto__ or constructor works as any other name", () =>
        {
            const page = new StackLayout({ stacks: ["__proto__", "constructor"], body: [pushing(raw("<p>"), "__proto__"), pushing(raw("<c>"), "constructor")] });

            expect(render(page)).toContain("<div data-stack=\"__proto__\"><p></div><div data-stack=\"constructor\"><c></div>");
        });
    });

    describe("what is pushed is rendered as any template is", () =>
    {
        test("its values are escaped by their place, and a blocked URL is replaced and logged", async () =>
        {
            const page = new StackLayout({ body: pushing(html`<a href="${ "javascript:alert(1)" }" title="${ "<t>" }">${ "<b>" }</a>`) });
            const rendered = await harness.render(page);

            expect(rendered.html).toContain("<a href=\"about:invalid\" title=\"&lt;t&gt;\">&lt;b&gt;</a>");
            expect(rendered.viewRecords).toHaveLength(1);
        });

        test("its tags carry the request's nonce, and trusted HTML is written as it is, with none added", () =>
        {
            const page = new StackLayout({ body: [pushing(html`<style>p{}</style>`), pushing(raw("<script>1</script>"))] });

            expect(harness.renderer.renderWithContext(page, new ScriptedViewRenderContext({ nonce: "n0" })))
                .toContain("<div data-stack=\"head\"><style nonce=\"n0\">p{}</style>\n<script>1</script></div>");
        });

        test("a view inside pushed content renders, and can push to another stack", () =>
        {
            const page = new StackLayout({
                stacks: ["head", "scripts"],
                body: pushing(html`<meta name="a">${ pushing(raw("<deep>"), "scripts") }`),
            });

            expect(render(page)).toContain("<div data-stack=\"head\"><meta name=\"a\"><i>component</i></div><div data-stack=\"scripts\"><deep></div>");
        });
    });

    describe("what is refused, by its reason", () =>
    {
        test("a push to a stack the page never placed names the stack and the view that pushed", () =>
        {
            const refusal = stackRefusalOf(html`<main>${ pushing(raw("<x>"), "styles") }</main>`);

            expect(refusal.reason).toBe(ViewStackReason.NothingPlaced);
            expect(refusal.stackName).toBe("styles");
            expect(refusal.origin).toBe("PushingComponent.render");
        });

        test("a stack placed twice", () =>
        {
            expect(stackRefusalOf(new StackLayout({ stacks: ["head", "head"], body: "" })).reason).toBe(ViewStackReason.PlacedTwice);
        });

        class OutletIn extends View<{ readonly place: string }>
        {
            public render(): Template
            {
                const outlet = this.stack("head");

                switch (this.props.place)
                {
                    case "attribute":
                        return html`<p title="${ outlet }">x</p>`;
                    case "url attribute":
                        return html`<a href="${ outlet }">x</a>`;
                    case "title":
                        return html`<title>${ outlet }</title>`;
                    case "textarea":
                        return html`<textarea>${ outlet }</textarea>`;
                    case "between attributes":
                        return html`<p ${ outlet }>x</p>`;
                    default:
                        return html`<p ${ this.attributes({ "data-x": outlet as unknown as string }) }>x</p>`;
                }
            }
        }

        test.each(["attribute", "url attribute", "title", "textarea", "between attributes", "a value of attributes()"])(
            "a stack placed in %s, which is not between tags",
            (place) =>
            {
                expect(stackRefusalOf(new OutletIn({ place: place })).reason).toBe(ViewStackReason.NotBetweenTags);
            }
        );

        test.each([
            ["an svg", (outlet: unknown) => html`<svg><g>${ outlet }</g></svg>`],
            ["a math", (outlet: unknown) => html`<math><mi>${ outlet }</mi></math>`],
            ["an SVG foreignObject, whose content is HTML inside SVG", (outlet: unknown) => html`<svg><foreignObject><div>${ outlet }</div></foreignObject></svg>`],
            ["a noscript", (outlet: unknown) => html`<noscript>${ outlet }</noscript>`],
        ] as const)("a stack placed inside %s, since what is pushed is rendered for a page's own level", (_place, placeOutlet) =>
        {
            class OutletInSpecialContent extends View
            {
                public render(): Template
                {
                    return placeOutlet(this.stack("head"));
                }
            }

            expect(stackRefusalOf(new OutletInSpecialContent()).reason).toBe(ViewStackReason.PlacedInsideSvgMathOrNoscript);
        });

        test("a stack placed inside SVG is named in the message, which says where to place it instead", () =>
        {
            class OutletInSvg extends View
            {
                public static readonly displayName: string = "OutletInSvg";

                public render(): Template
                {
                    return html`<svg>${ this.stack("icons") }</svg>`;
                }
            }

            expect(stackRefusalOf(new OutletInSvg()).message).toBe(
                "The stack \"icons\" is placed inside SVG, MathML or a <noscript>, in OutletInSvg.render. What is pushed to a " +
                "stack is rendered for a page's own level, so place ${ this.stack(\"icons\") } there, such as inside <head> " +
                "or at the end of <body>."
            );
        });

        test("a stack placed inside content that is being pushed", () =>
        {
            class PlacingInPush extends View
            {
                public render(): Template
                {
                    this.pushTo("head", html`<b>${ this.stack("other") }</b>`);

                    return html`${ this.stack("head") }`;
                }
            }

            expect(stackRefusalOf(new PlacingInPush()).reason).toBe(ViewStackReason.PlacedInPushedContent);
        });

        test.each([
            ["text", "<script>x</script>"],
            ["a number", 5],
            ["null", null],
            ["an array", [raw("<x>")]],
            ["a view", new StackLayout({ body: "" })],
            ["a Promise", Promise.resolve(raw("<x>"))],
            ["an object shaped like trusted HTML", { html: "<script>x</script>" }],
        ] as const)("a push of %s, which is neither a template nor trusted HTML", (_kind, content) =>
        {
            const refusal = stackRefusalOf(new StackLayout({ body: pushing(content) }));

            expect(refusal.reason).toBe(ViewStackReason.InvalidContent);
            expect(refusal.message).not.toContain("<script>x</script>");
        });

        test.each([
            ["stack()", (view: { stack(name: unknown): unknown }) => view.stack("")],
            ["stack() given a number", (view: { stack(name: unknown): unknown }) => view.stack(3)],
            ["pushTo()", (view: { pushTo(name: unknown, content: unknown): unknown }) => view.pushTo("", raw("<x>"))],
        ] as const)("a name that is not text that is not empty, given to %s", (_helper, callHelper) =>
        {
            class NamingView extends View
            {
                public render(): Template
                {
                    callHelper(this as unknown as { stack(name: unknown): unknown; pushTo(name: unknown, content: unknown): unknown });

                    return html`${ this.stack("head") }`;
                }
            }

            expect(stackRefusalOf(new NamingView()).reason).toBe(ViewStackReason.InvalidName);
        });
    });

    describe("what a refusal or a render leaves behind", () =>
    {
        test("a push that is refused leaves the page's own output as it was, so the next render is clean", () =>
        {
            const page = new StackLayout({ body: [pushing(raw("<kept>")), pushing(5)] });

            expect(stackRefusalOf(page).reason).toBe(ViewStackReason.InvalidContent);
            expect(render(new StackLayout({ body: "next" }))).toBe("<head><div data-stack=\"head\"></div></head><body>next</body>");
        });

        test("one render's pushes are not in the next render's stacks", () =>
        {
            render(new StackLayout({ body: pushing(raw("<first>")) }));

            expect(render(new StackLayout({ body: "" }))).not.toContain("<first>");
        });

        test("pushTo() called outside a render throws ViewHelperUnavailableError naming it", () =>
        {
            const component = pushing(raw("<x>"));
            const failure = FailureCapture.thrown(() => (component as unknown as { pushTo(name: string, content: unknown): void }).pushTo("head", raw("<x>")));

            expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
            expect((failure as Error).message).toContain("pushTo");
        });
    });
});
