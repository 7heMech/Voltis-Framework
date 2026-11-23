import { beforeAll, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ScriptedViewRenderContext } from "@voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { JsonDataBlockError } from "@voltis/modules/View/Errors/JsonDataBlockError";
import { ViewHelperUnavailableError } from "@voltis/modules/View/Errors/ViewHelperUnavailableError";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import { SanitisationPolicy } from "@voltis/modules/View/Sanitisation/SanitisationPolicy";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * The `View` base: its props, and the helpers a view calls on itself.
 * The helpers that read the render in progress (the sanitiser, the
 * session, the links, the stacks, the front end) work only while the
 * view renders, and say so, naming themselves, when called at any other
 * time. Those that only build a value work anywhere.
 */
const renderer = new ViewRenderer(new HtmlSanitiser());

/** What a helper given the view's name does when called. */
type HelperCall = (view: HelperView) => unknown;

/** A view that calls, in its render(), whatever helper the case gives it. */
class HelperView extends View<{ readonly call: HelperCall }>
{
    public render(): Template
    {
        return html`${ this.props.call(this) as Template }`;
    }

    public callSanitise(): unknown { return this.sanitise("<b>x</b>"); }
    public callOld(): unknown { return this.old("title"); }
    public callErrors(): unknown { return this.errors("title"); }
    public callCsrfInputField(): unknown { return this.csrfInputField(); }
    public callCsrfMetaTag(): unknown { return this.csrfMetaTag(); }
    public callRoute(): unknown { return this.route("home"); }
    public callUrl(): unknown { return this.url("/a"); }
    public callPushTo(): unknown { return this.pushTo("head", html`<i></i>`); }
    public callAssets(): unknown { return this.assets("shared/resources/main.ts"); }
    public callJsonDataBlock(): unknown { return this.jsonDataBlock("data", { a: "</script>" }); }
    public callAttributes(): unknown { return this.attributes({ id: "x" }); }
    public callStack(): unknown { return this.stack("head"); }
}

const RENDER_BOUND_HELPERS: readonly (readonly [helperName: string, call: HelperCall])[] = [
    ["sanitise", (view) => view.callSanitise()],
    ["old", (view) => view.callOld()],
    ["errors", (view) => view.callErrors()],
    ["csrfInputField", (view) => view.callCsrfInputField()],
    ["csrfMetaTag", (view) => view.callCsrfMetaTag()],
    ["route", (view) => view.callRoute()],
    ["url", (view) => view.callUrl()],
    ["pushTo", (view) => view.callPushTo()],
    ["assets", (view) => view.callAssets()],
];

/** A view whose constructor calls a helper, as a view that reads in its constructor would. */
function constructedCalling(call: HelperCall): unknown
{
    class ConstructorCallingView extends HelperView
    {
        public constructor()
        {
            super({ call: call });
            call(this);
        }
    }

    return FailureCapture.thrown(() => new ConstructorCallingView());
}

describe("View", () =>
{
    beforeAll(() =>
    {
        ensureTestLoggerBootstrapped();
    });

    test("a view keeps its props as given, and a view with no props has a frozen empty object", () =>
    {
        const props = { call: (): unknown => "" };

        class NoPropsView extends View
        {
            public render(): Template
            {
                return html`x`;
            }
        }

        expect(new HelperView(props).props).toBe(props);
        expect(new NoPropsView().props).toEqual({});
        expect(Object.isFrozen(new NoPropsView().props)).toBe(true);
    });

    describe.each(RENDER_BOUND_HELPERS)("%s()", (helperName, call) =>
    {
        test("called before any render, it throws ViewHelperUnavailableError naming itself", () =>
        {
            const failure = FailureCapture.thrown(() => call(new HelperView({ call: call })));

            expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
            expect((failure as Error).message).toContain(helperName);
            expect((failure as Error).message).toContain("only while the view renders");
        });

        test("called in the view's constructor, it throws the same way", () =>
        {
            const failure = constructedCalling(call);

            expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
            expect((failure as Error).message).toContain(helperName);
        });

        test("called after the render has ended, it throws the same way", () =>
        {
            let keptView: HelperView | null = null;

            renderer.render(new HelperView({ call: (view) =>
            {
                keptView = view;

                return null;
            } }));

            const failure = FailureCapture.thrown(() => call(keptView!));

            expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
        });
    });

    test.each([
        ["old", (view: HelperView) => view.callOld()],
        ["errors", (view: HelperView) => view.callErrors()],
        ["csrfInputField", (view: HelperView) => view.callCsrfInputField()],
        ["csrfMetaTag", (view: HelperView) => view.callCsrfMetaTag()],
    ] as const)("%s(), rendered with no session to read, throws naming itself and why", (helperName, call) =>
    {
        const failure = FailureCapture.thrown(() => renderer.render(new HelperView({ call: call })));

        expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
        expect((failure as Error).message).toContain(helperName);
        expect((failure as Error).message).toContain("this render has no session to read");
    });

    test.each([
        ["route", (view: HelperView) => view.callRoute()],
        ["url", (view: HelperView) => view.callUrl()],
    ] as const)("%s(), rendered with nothing to build URLs with, throws naming itself and why", (helperName, call) =>
    {
        const failure = FailureCapture.thrown(() => renderer.render(new HelperView({ call: call })));

        expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
        expect((failure as Error).message).toContain(helperName);
        expect((failure as Error).message).toContain("this render has nothing to build URLs with");
    });

    test("assets() on a renderer built with no front end throws naming itself", () =>
    {
        const failure = FailureCapture.thrown(() => renderer.render(new HelperView({ call: (view) => view.callAssets() })));

        expect(failure).toBeInstanceOf(ViewHelperUnavailableError);
        expect((failure as Error).message).toContain("assets");
    });

    test("jsonDataBlock(), attributes() and stack() build their values anywhere, a render or none", () =>
    {
        const view = new HelperView({ call: () => null });

        expect((view.callJsonDataBlock() as { html: string }).html).toBe("<script type=\"application/json\" id=\"data\">{\"a\":\"\\u003c/script\\u003e\"}</script>");
        expect((view.callAttributes() as { entries: readonly unknown[] }).entries).toHaveLength(1);
        expect((view.callStack() as { name: string }).name).toBe("head");
    });

    describe("the helpers that build a value, reaching the page through a view", () =>
    {
        test("sanitise() cleans with the standard policy, or the one given", () =>
        {
            class CommentView extends View<{ readonly body: string; readonly policy?: SanitisationPolicy }>
            {
                public render(): Template
                {
                    return html`<div>${ this.sanitise(this.props.body, this.props.policy) }</div>`;
                }
            }

            const body = "<p class=\"c\">a<script>x</script></p>";

            expect(renderer.render(new CommentView({ body: body }))).toBe("<div><p>a</p></div>");
            expect(renderer.render(new CommentView({ body: body, policy: SanitisationPolicy.standard().allowClasses("p", ["c"]) })))
                .toBe("<div><p class=\"c\">a</p></div>");
        });

        test("jsonDataBlock() writes a JSON block with the id given, which the request's nonce never reaches", () =>
        {
            const written = renderer.renderWithContext(
                new HelperView({ call: (view) => view.callJsonDataBlock() }),
                new ScriptedViewRenderContext({ nonce: "n1" })
            );

            expect(written).toBe("<script type=\"application/json\" id=\"data\">{\"a\":\"\\u003c/script\\u003e\"}</script>");
        });

        test.each([
            ["an empty id", ""],
            ["a number for an id", 5],
            ["null for an id", null],
        ])("jsonDataBlock() refuses %s", (_label, elementId) =>
        {
            class IdView extends View
            {
                public render(): Template
                {
                    return html`${ this.jsonDataBlock(elementId as string, {}) }`;
                }
            }

            const failure = FailureCapture.thrown(() => renderer.render(new IdView()));

            expect(failure).toBeInstanceOf(JsonDataBlockError);
            expect((failure as Error).message).toContain("it needs the id a script will find the block by");
        });

        test("jsonDataBlock() escapes its id like any attribute", () =>
        {
            class IdView extends View
            {
                public render(): Template
                {
                    return html`${ this.jsonDataBlock("a\"><script>", 1) }`;
                }
            }

            expect(renderer.render(new IdView())).toBe("<script type=\"application/json\" id=\"a&quot;&gt;&lt;script&gt;\">1</script>");
        });

        test("attributes() writes a set between a tag's attributes", () =>
        {
            class LinkView extends View
            {
                public render(): Template
                {
                    return html`<a ${ this.attributes({ href: "/x", "aria-current": "page", hidden: false }) }>x</a>`;
                }
            }

            expect(renderer.render(new LinkView())).toBe("<a  href=\"/x\" aria-current=\"page\">x</a>");
        });
    });
});
