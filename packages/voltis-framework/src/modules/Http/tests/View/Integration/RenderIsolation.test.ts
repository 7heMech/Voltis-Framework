import { describe, expect, test } from "bun:test";

import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * Two requests in flight at once, from two visitors with sessions of
 * their own, each held open before its page renders. Each page shows
 * only its own request's nonce and its own visitor's old input,
 * validation errors and CSRF token, whichever request is let go first:
 * nothing a render reads is kept between requests.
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

/** What one visitor's page showed, read from its HTML. */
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
        token: /<input type="hidden" name="_token" value="([^"]+)">/.exec(body)?.[1] ?? null,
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

describe("one render never shows another request's state", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        ["the second visitor's page is let go first", ["bea", "ada"]],
        ["the first visitor's page is let go first", ["ada", "bea"]],
    ])("two visitors' pages in flight at once each show their own nonce, old input, errors and token, when %s", async (_, releaseOrder) =>
    {
        const gates = new Map<string, RequestGate>([["ada", new RequestGate()], ["bea", new RequestGate()]]);
        const harness = signUpHarness(gates);
        const ada = harness.browser();
        const bea = harness.browser();
        const adaToken = await (await ada.send("/token")).response.text();
        const beaToken = await (await bea.send("/token")).response.text();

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
});
