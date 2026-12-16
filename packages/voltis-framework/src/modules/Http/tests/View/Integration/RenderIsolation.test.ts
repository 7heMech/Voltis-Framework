import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ErrorViewProps } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";

import { CsrfTokenMask } from "#voltis/modules/Session/Csrf/CsrfTokenMask";
import type { SentRequest } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { html } from "#voltis/modules/View/Helpers/html";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * Two requests in flight at once, each held open before its page
 * renders. Each page shows only its own request's state, whichever
 * request is let go first: the nonce, and the old input, validation
 * errors and CSRF token of its own visitor's session; what a page's
 * views push to its stacks; the front end's tags, which a page writes
 * once however many of its views ask for them; and, for an error view,
 * the field errors of its own request. Nothing a render reads or writes
 * is kept between requests.
 */

class SignUpFormView extends View
{
    public render(): Template
    {
        return html`
            <style>form { margin: 0; }</style>
            <form method="post" action="/sign-up">
                ${ this.csrfInputField() }
                <input name="name" value="${ this.old("name") }">
                ${ this.errors("name").map((message) => html`<b>${ message }</b>`) }
            </form>
        `;
    }
}

/** A part of a page that pushes the visitor's name to the page's head, and loads the front end's entry a second time. */
class VisitorBadgeView extends View<{ readonly visitor: string }>
{
    public render(): Template
    {
        this.pushTo("head", html`<meta name="visitor" content="${ this.props.visitor }">`);

        return html`
            <p>${ this.props.visitor }</p>
            ${ this.assets(MAIN_ENTRY) }
        `;
    }
}

/** A page whose head holds what its views pushed, and the front end's tags. */
class StackedPageView extends View<{ readonly visitor: string }>
{
    public render(): Template
    {
        return html`
            <head>
                ${ this.assets(MAIN_ENTRY) }
                ${ this.stack("head") }
            </head>
            <body>
                ${ new VisitorBadgeView({ visitor: this.props.visitor }) }
            </body>
        `;
    }
}

/** An error view that shows each field's messages, inside a styled page. */
class FieldErrorsView extends View<ErrorViewProps>
{
    public render(): Template
    {
        return html`
            <style>main { margin: 0; }</style>
            <main data-status="${ this.props.status }">
                ${ Object.entries(this.props.fieldErrors).map(([field, messages]) => html`<b>${ field }: ${ messages.join(" ") }</b>`) }
            </main>
        `;
    }
}

const MAIN_ENTRY = "shared/resources/main.ts";

/** A point a request's handler stops at until the case lets it go, with a signal that it has got there. */
class RequestGate
{
    public readonly arrived: PromiseWithResolvers<void> = Promise.withResolvers<void>();
    public readonly release: PromiseWithResolvers<void> = Promise.withResolvers<void>();

    public async holdRequest(): Promise<void>
    {
        this.arrived.resolve();

        await this.release.promise;
    }
}

/**
 * What one visitor's page showed, read from its HTML. `token` is the
 * session's CSRF token the page's hidden field is a disguise of, since a
 * session's one token reads as different text every time it is written.
 */
type RenderedFormState = {
    readonly nonce: string | null;
    readonly token: string | null;
    readonly oldName: string | null;
    readonly errors: readonly string[];
};

function readFormState(body: string): RenderedFormState
{
    return {
        nonce: /<style nonce="([^"]+)">/.exec(body)?.[1] ?? null,
        token: CsrfTokenMask.reveal(/<input type="hidden" name="_token" value="([^"]+)">/.exec(body)?.[1] ?? ""),
        oldName: /<input name="name" value="([^"]*)">/.exec(body)?.[1] ?? null,
        errors: [...body.matchAll(/<b>([^<]*)<\/b>/g)].map((match) => match[1] ?? ""),
    };
}

/**
 * A harness whose GET /sign-up waits at the gate its `visitor` query
 * names, whose POST fails validation naming the name sent, and whose
 * GET /token answers with the session's CSRF token, which a case reads
 * before the pages it compares.
 */
function signUpHarness(gates: ReadonlyMap<string, RequestGate>): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({
        viewRenderer: new ViewRenderer(new HtmlSanitiser()),
        contentSecurityPolicyUsesNonce: true,
    });

    harness.route("GET", "/sign-up", async (context) =>
    {
        const visitor = context.request.query.get("visitor");
        const gate = typeof visitor === "string" ? gates.get(visitor) : undefined;

        if (gate !== undefined)
        {
            await gate.holdRequest();
        }

        return context.response.view(SignUpFormView);
    });

    harness.route("GET", "/token", (context) => context.response.text(context.session.csrfToken()));

    harness.route("POST", "/sign-up", async (context) =>
    {
        const fields = await context.request.body.all();

        throw new ValidationException({ name: [`The name ${String(fields["name"])} is taken.`] });
    });

    return harness;
}

/**
 * Sends the two requests at once, holds both at their gates until both
 * have arrived, then lets them go in `releaseOrder` and answers each
 * visitor's response.
 */
async function sendBothThenRelease(
    gates: ReadonlyMap<string, RequestGate>,
    send: (visitor: string) => Promise<SentRequest>,
    releaseOrder: readonly string[]
): Promise<ReadonlyMap<string, SentRequest>>
{
    const pending = new Map([...gates.keys()].map((visitor) => [visitor, send(visitor)] as const));

    await Promise.all([...gates.values()].map((gate) => gate.arrived.promise));

    const sent = new Map<string, SentRequest>();

    for (const visitor of releaseOrder)
    {
        gates.get(visitor)?.release.resolve();
        sent.set(visitor, await (pending.get(visitor) ?? Promise.reject(new Error(`No request for ${visitor}.`))));
    }

    return sent;
}

/** The answer sent to `visitor`, which must have been sent. */
function sentTo(sent: ReadonlyMap<string, SentRequest>, visitor: string): SentRequest
{
    const request = sent.get(visitor);

    if (request === undefined)
    {
        throw new Error(`No answer was sent to ${visitor}.`);
    }

    return request;
}

const RELEASE_ORDERS = [
    ["the second visitor's page is let go first", ["bea", "ada"]],
    ["the first visitor's page is let go first", ["ada", "bea"]],
] as const;

describe("one render never shows another request's state", () =>
{
    SessionTestWiring.installIsolation();

    let applicationRoot: string;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-render-isolation-"));
        new FrontEndBuildFiles(applicationRoot).writeManifest({ [MAIN_ENTRY]: { file: "assets/main-4f2a.js", isEntry: true } });
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    /** Two gates, one for each visitor. */
    function gatesForBoth(): Map<string, RequestGate>
    {
        return new Map<string, RequestGate>([["ada", new RequestGate()], ["bea", new RequestGate()]]);
    }

    test.each([
        ["the second visitor's page is let go first", ["bea", "ada"]],
        ["the first visitor's page is let go first", ["ada", "bea"]],
    ])("two visitors' pages in flight at once each show their own nonce, old input, errors and token, when %s", async (_, releaseOrder) =>
    {
        const gates = new Map<string, RequestGate>([["ada", new RequestGate()], ["bea", new RequestGate()]]);
        const harness = signUpHarness(gates);
        const ada = harness.browser();
        const bea = harness.browser();
        const adaToken = CsrfTokenMask.reveal(await (await ada.send("/token")).response.text());
        const beaToken = CsrfTokenMask.reveal(await (await bea.send("/token")).response.text());

        expect([adaToken, beaToken]).not.toContain(null);

        const adaFailed = await ada.submitForm("/sign-up", { name: "Ada <script>" }, { refererPath: "/sign-up?visitor=ada" });
        const beaFailed = await bea.submitForm("/sign-up", { name: "Bea \"quoted\"" }, { refererPath: "/sign-up?visitor=bea" });

        expect([adaFailed.response.status, beaFailed.response.status]).toEqual([303, 303]);

        const pages = new Map<string, Promise<SentRequest>>([
            ["ada", ada.followRedirect(adaFailed)],
            ["bea", bea.followRedirect(beaFailed)],
        ]);

        // Both handlers are held at their gates before either renders.
        await Promise.all([...gates.values()].map((gate) => gate.arrived.promise));

        const sentPages = new Map<string, SentRequest>();

        for (const visitor of releaseOrder)
        {
            gates.get(visitor)?.release.resolve();
            sentPages.set(visitor, await (pages.get(visitor) ?? Promise.reject(new Error(`No page for ${visitor}.`))));
        }

        const adaPage = sentPages.get("ada");
        const beaPage = sentPages.get("bea");

        if (adaPage === undefined || beaPage === undefined)
        {
            throw new Error("Both pages were expected to have been answered.");
        }

        const adaState = readFormState(await adaPage.response.text());
        const beaState = readFormState(await beaPage.response.text());

        expect(adaState).toEqual({
            nonce: adaPage.context.cspNonce,
            token: adaToken,
            oldName: "Ada &lt;script&gt;",
            errors: ["The name Ada &lt;script&gt; is taken."],
        });
        expect(beaState).toEqual({
            nonce: beaPage.context.cspNonce,
            token: beaToken,
            oldName: "Bea &quot;quoted&quot;",
            errors: ["The name Bea &quot;quoted&quot; is taken."],
        });
        expect(adaState.nonce).not.toBe(beaState.nonce);
        expect(adaState.token).not.toBe(beaState.token);
    });

    test.each(RELEASE_ORDERS)("two pages in flight at once each hold only what their own views pushed to a stack, and their own front-end tags, once, when %s", async (_, releaseOrder) =>
    {
        const gates = gatesForBoth();
        const harness = SessionKernelHarness.create({
            viewRenderer: new ViewRenderer(new HtmlSanitiser(), AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: false })),
            contentSecurityPolicyUsesNonce: true,
        });

        harness.plainRoute("GET", "/stacked", async (context) =>
        {
            const visitor = String(context.request.query.get("visitor"));

            await gates.get(visitor)?.holdRequest();

            return context.response.view(StackedPageView, { visitor: visitor });
        });

        const sent = await sendBothThenRelease(gates, async (visitor) => await harness.send(`/stacked?visitor=${visitor}`), releaseOrder);

        for (const [visitor, other] of [["ada", "bea"], ["bea", "ada"]] as const)
        {
            const answer = sentTo(sent, visitor);
            const page = await answer.response.text();

            expect([...page.matchAll(/<meta name="visitor" content="([^"]*)">/gu)].map((match) => match[1])).toEqual([visitor]);
            expect(page).not.toContain(`content="${other}"`);
            expect([...page.matchAll(/<script type="module" src="\/build\/assets\/main-4f2a\.js" nonce="([^"]*)">/gu)].map((match) => match[1])).toEqual([answer.context.cspNonce]);
        }
    });

    test.each(RELEASE_ORDERS)("two error views in flight at once each show only their own request's field errors and nonce, when %s", async (_, releaseOrder) =>
    {
        const gates = gatesForBoth();
        // The error path reads whether to stamp the nonce from the stamper's
        // own policy, as the server's does.
        const stamper = new SecurityHeaderStamper(
            new SecurityHeadersConfigurationNormaliser().normalise({ contentSecurityPolicy: { policy: "style-src 'self' 'nonce-{csp-nonce}'" } } as never)
        );
        const harness = SessionKernelHarness.create({
            viewRenderer: new ViewRenderer(new HtmlSanitiser()),
            errorViews: ErrorViewMap.empty().with({ default: FieldErrorsView }),
            securityHeaderStamper: stamper,
            contentSecurityPolicyUsesNonce: stamper.policyUsesNonce,
        });

        harness.plainRoute("GET", "/search", async (context) =>
        {
            const visitor = String(context.request.query.get("visitor"));

            await gates.get(visitor)?.holdRequest();

            throw new ValidationException({ query: [`The search ${visitor} found nothing.`] });
        });

        const sent = await sendBothThenRelease(
            gates,
            async (visitor) => await harness.send(`/search?visitor=${visitor}`, { headers: { "Accept": "text/html" } }),
            releaseOrder
        );

        for (const [visitor, other] of [["ada", "bea"], ["bea", "ada"]] as const)
        {
            const answer = sentTo(sent, visitor);
            const page = await answer.response.text();

            expect(answer.response.status).toBe(422);
            expect([...page.matchAll(/<b>([^<]*)<\/b>/gu)].map((match) => match[1])).toEqual([`query: The search ${visitor} found nothing.`]);
            expect(page).not.toContain(other);
            expect(/<style nonce="([^"]+)">/u.exec(page)?.[1]).toBe(answer.context.cspNonce);
            expect(answer.response.headers.get("Content-Security-Policy")).toBe(`style-src 'self' 'nonce-${answer.context.cspNonce}'`);
        }
    });
});
