import { describe, expect, test } from "bun:test";

import { Command } from "#voltis/modules/Console/Command";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { ViewRenderingUnavailableError } from "#voltis/modules/Http/View/Errors/ViewRenderingUnavailableError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { ScriptedConsoleIo } from "#voltis/modules/Testing/Internal/Console/ScriptedConsoleIo";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { InvalidRenderableError } from "#voltis/modules/View/Errors/InvalidRenderableError";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { html } from "#voltis/modules/View/Helpers/html";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * `response.view()` is how a route answers with a page: the view is
 * built with the props given, rendered with the request's own context,
 * and written as an HTML response with its charset. The same renderer an
 * application injects renders here, so a view injected into a command
 * renders as well, with no request to read.
 */
class GreetingView extends View<{ readonly name: string }>
{
    public render(): Template
    {
        return html`<p>Hello, ${ this.props.name }</p>`;
    }
}

class PlainView extends View
{
    public render(): Template
    {
        return html`<p>plain</p>`;
    }
}

class LinkingView extends View
{
    public render(): Template
    {
        return html`<a href="${ this.url("/about") }">${ this.sanitise("<b>About</b>") }</a>`;
    }
}

class NotAView
{
    public render(): Template
    {
        return html`<p>forged</p>`;
    }
}

function harnessWithViews(): SessionKernelHarness
{
    return SessionKernelHarness.create({ viewRenderer: new ViewRenderer(new HtmlSanitiser()) });
}

describe("response.view()", () =>
{
    SessionTestWiring.installIsolation();

    test("a view with props is rendered as an HTML page with its charset, at 200", async () =>
    {
        const harness = harnessWithViews();

        harness.plainRoute("GET", "/greet", (context) => context.response.view(GreetingView, { name: "<Ada>" }));

        const { response } = await harness.send("/greet");

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
        expect(await response.text()).toBe("<p>Hello, &lt;Ada&gt;</p>");
    });

    test("a view with no props is given the status as its second argument, and one with props as its third", async () =>
    {
        const harness = harnessWithViews();

        harness.plainRoute("GET", "/missing", (context) => context.response.view(PlainView, HttpStatus.NOT_FOUND));
        harness.plainRoute("GET", "/gone", (context) => context.response.view(GreetingView, { name: "x" }, HttpStatus.GONE));

        const missing = await harness.send("/missing");
        const gone = await harness.send("/gone");

        expect([missing.response.status, await missing.response.text()]).toEqual([404, "<p>plain</p>"]);
        expect(gone.response.status).toBe(410);
    });

    test("a view renders with the request's own context: its links are built by the request's URL generator", async () =>
    {
        const harness = harnessWithViews();

        harness.plainRoute("GET", "/page", (context) => context.response.view(LinkingView));

        const { response } = await harness.send("/page");

        expect(await response.text()).toBe("<a href=\"/about\"><b>About</b></a>");
    });

    test("a class that does not extend View is refused, and the response is left as it was", async () =>
    {
        const harness = harnessWithViews();
        const seen: { status: number; body: unknown; failure: unknown }[] = [];

        harness.plainRoute("GET", "/forged", (context) =>
        {
            context.response.json({ kept: true }, HttpStatus.ACCEPTED);

            const failure = FailureCapture.thrown(() => context.response.view(NotAView as unknown as typeof PlainView));

            seen.push({ status: context.response.status, body: context.response.body, failure: failure });

            return context.response;
        });

        await harness.send("/forged");

        expect(seen[0]?.failure).toBeInstanceOf(InvalidRenderableError);
        expect(seen[0]?.status).toBe(202);
        expect(seen[0]?.body).toBe("{\"kept\":true}");
    });

    test("a response built with no view renderer throws ViewRenderingUnavailableError", () =>
    {
        const context = testContext(new Request("http://app.test/"));
        const failure = FailureCapture.thrown(() => context.response.view(PlainView));

        expect(failure).toBeInstanceOf(ViewRenderingUnavailableError);
        expect((failure as ViewRenderingUnavailableError).code).toBe("http-view-rendering-unavailable");
    });

    test("an injected renderer used inside a request renders with no request's context, so its link helpers throw", async () =>
    {
        const renderer = new ViewRenderer(new HtmlSanitiser());
        const harness = SessionKernelHarness.create({ viewRenderer: renderer });
        const failures: unknown[] = [];

        harness.plainRoute("GET", "/inside", (context) =>
        {
            failures.push(FailureCapture.thrown(() => renderer.render(new LinkingView())));

            return context.response.text("ok");
        });

        await harness.send("/inside");

        expect(failures[0]).toBeInstanceOf(ViewHelperUnavailableError);
        expect((failures[0] as Error).message).toContain("url");
    });

    test("a view rendered in a command renders what needs no request, and its link helpers throw", async () =>
    {
        const renderer = new ViewRenderer(new HtmlSanitiser());

        class RenderCommand extends Command
        {
            public static override readonly displayName: string = "RenderCommand";
            public static readonly signature = defineSignature("render:page");
            public static readonly description = "Renders a page.";

            public written: string = "";

            public async handle(): Promise<number>
            {
                this.written = renderer.render(new GreetingView({ name: "mail" }));
                renderer.render(new LinkingView());

                return 0;
            }
        }

        const command = new RenderCommand();
        const run = CommandTestRunner.run({
            command: command,
            commandName: "render:page",
            signature: RenderCommand.signature,
            values: {},
            application: null,
            io: new ScriptedConsoleIo(CapturedConsoleStreams.create(), []),
            handle: () => command.handle(),
        });

        expect(await FailureCapture.rejection(() => run)).toBeInstanceOf(ViewHelperUnavailableError);
        expect(command.written).toBe("<p>Hello, mail</p>");
    });
});
