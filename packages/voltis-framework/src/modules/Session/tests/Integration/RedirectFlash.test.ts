import { describe, expect, test } from "bun:test";

import { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

/**
 * The redirect helpers that flash through the session, through the real
 * kernel: what `with()`, `withErrors()` and `withInput()` put in the
 * session is read on the request the redirect leads to, and gone on the
 * one after, which is how a form shows its errors and keeps what the
 * visitor typed. A password typed into the form is never kept.
 */

const NoticeSession = SessionSchema.define("notice", { status: SessionSchema.value<string>() });

const FORM_POST = {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: "http://app.test/register" },
} as const;

/** A harness with a sign-up form: a GET that shows it, and a POST that sends the visitor back with flashed data. */
function harnessWithForm(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create();

    harness.route("GET", "/register", (context) =>
    {
        return context.response.json({
            status: context.session.get(NoticeSession.status) ?? null,
            errors: context.session.errors(),
            oldInput: context.session.oldInput(),
        });
    });
    harness.route("POST", "/register", async (context) =>
    {
        const errors = new ErrorBag();

        errors.add("email", "The email field is required.");

        return context.redirect
            .withErrors(errors)
            .withInput(await context.request.body.all())
            .back({ fallback: "/register" });
    });
    harness.route("POST", "/register/messages", (context) =>
    {
        return context.redirect.withErrors({ name: ["The name is too long.", "The name is taken."] }).to("/register");
    });
    harness.route("POST", "/register/done", (context) =>
    {
        return context.redirect.with(NoticeSession.status, "Welcome aboard.").to("/register");
    });

    return harness;
}

describe("RedirectFlash — what the next request reads", () =>
{
    SessionTestWiring.installIsolation();

    test("with() flashes a value the redirected-to request reads, and the request after that does not", async () =>
    {
        const browser = harnessWithForm().browser();
        const redirected = await browser.send("/register/done", { method: "POST", headers: { Accept: "application/json" } });
        const shown = await browser.send("/register", { headers: { Accept: "application/json" } });
        const shownAgain = await browser.send("/register", { headers: { Accept: "application/json" } });

        expect([redirected.response.status, redirected.response.headers.get("Location")]).toEqual([302, "http://app.test/register"]);
        expect(((await shown.response.json()) as { readonly status: unknown }).status).toBe("Welcome aboard.");
        expect(((await shownAgain.response.json()) as { readonly status: unknown }).status).toBeNull();
    });

    test("withErrors() and withInput() send the visitor back with their errors and what they typed, leaving the password out", async () =>
    {
        const browser = harnessWithForm().browser();
        const redirected = await browser.send("/register", { ...FORM_POST, body: "email=&name=Ada&password=hunter2&password_confirmation=hunter2" });
        const shown = await browser.send("/register", { headers: { Accept: "application/json" } });
        const shownAgain = await browser.send("/register", { headers: { Accept: "application/json" } });

        expect(redirected.response.headers.get("Location")).toBe("http://app.test/register");
        expect(await shown.response.json()).toEqual({
            status: null,
            errors: { email: ["The email field is required."] },
            oldInput: { email: "", name: "Ada" },
        });
        expect(await shownAgain.response.json()).toEqual({ status: null, errors: {}, oldInput: {} });
    });

    test("withErrors() takes messages by field as well as an error bag", async () =>
    {
        const browser = harnessWithForm().browser();

        await browser.send("/register/messages", { method: "POST", headers: { Accept: "application/json" } });

        const shown = await browser.send("/register", { headers: { Accept: "application/json" } });

        expect(((await shown.response.json()) as { readonly errors: unknown }).errors).toEqual({ name: ["The name is too long.", "The name is taken."] });
    });

    test("the flashed data is what stores the session: a visitor with none gets a session cookie on the redirect", async () =>
    {
        const browser = harnessWithForm().browser();
        const redirected = await browser.send("/register/done", { method: "POST", headers: { Accept: "application/json" } });

        expect(redirected.sessionSetCookie).not.toBeNull();
        expect(redirected.response.headers.get("Cache-Control")).toBe("private, no-store");
    });
});

describe("RedirectFlash — on a route with no session", () =>
{
    SessionTestWiring.installIsolation();

    test("each flash helper throws SessionNotStartedError, while back() needs no session", async () =>
    {
        const harness = SessionKernelHarness.create();
        const met: Record<string, unknown> = {};

        harness.plainRoute("POST", "/plain", (context) =>
        {
            met["with"] = FailureCapture.thrown(() => context.redirect.with(NoticeSession.status, "Saved"));
            met["withErrors"] = FailureCapture.thrown(() => context.redirect.withErrors({ email: ["Required."] }));
            met["withInput"] = FailureCapture.thrown(() => context.redirect.withInput({ email: "ada@example.test" }));

            return context.redirect.back({ fallback: "/home" });
        });

        const sent = await harness.send("/plain", { method: "POST", headers: { Accept: "application/json", Referer: "http://evil.test/" } });

        for (const helper of ["with", "withErrors", "withInput"])
        {
            expect([helper, met[helper] instanceof SessionNotStartedError]).toEqual([helper, true]);
            expect((met[helper] as SessionNotStartedError).reason).toBe("no-session-middleware");
        }

        expect(sent.response.headers.get("Location")).toBe("http://app.test/home");
        expect(sent.setCookies).toEqual([]);
    });
});
