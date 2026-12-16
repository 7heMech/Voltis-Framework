import { describe, expect, test } from "bun:test";

import { SessionNotStartedError } from "#voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionKernelHarnessOptions } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ErrorBag } from "#voltis/modules/Validation/ErrorBag";

/**
 * The redirect helpers that flash through the session, through the real
 * kernel: what `with()`, `withErrors()` and `withInput()` put in the
 * session is read on the request the redirect leads to, and gone on the
 * one after, which is how a form shows its errors and keeps what the
 * visitor typed. A password typed into the form is never kept, nor any
 * field the never-flash lists name, at any depth of the input.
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

/**
 * A harness whose `POST /keep` flashes everything it was sent with
 * `withInput()`, and whose `GET /kept` answers what was kept, with the
 * session's never-flash lists as `input` sets them.
 */
function harnessKeepingInput(input: NonNullable<SessionKernelHarnessOptions["session"]>["input"] = undefined): SessionKernelHarness
{
    const harness = SessionKernelHarness.create(input === undefined ? {} : { session: { input: input } });

    harness.route("POST", "/keep", async (context) =>
    {
        return context.redirect.withInput(await context.request.body.all()).to("/kept");
    });
    harness.route("GET", "/kept", (context) =>
    {
        return context.response.json({ oldInput: context.session.oldInput() });
    });

    return harness;
}

/** Sends `body` to `POST /keep` and answers what the next request read back as the old input. */
async function inputKeptFrom(harness: SessionKernelHarness, body: string, contentType: string = "application/json"): Promise<unknown>
{
    const browser = harness.browser();

    await browser.send("/keep", { method: "POST", body: body, headers: { "Content-Type": contentType, "Accept": "application/json" } });

    return ((await (await browser.send("/kept", { headers: { "Accept": "application/json" } })).response.json()) as { readonly oldInput: unknown }).oldInput;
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

describe("RedirectFlash — the fields withInput() never keeps", () =>
{
    SessionTestWiring.installIsolation();

    test("by default, a field whose name contains password or token is left out, at any depth and in any letter case", async () =>
    {
        const kept = await inputKeptFrom(harnessKeepingInput(), JSON.stringify({
            name: "Ada",
            password: "p1",
            newPassword: "p2",
            PASSWORD_CONFIRMATION: "p3",
            reset_token: "t1",
            apiToken: "t2",
            _token: "t3",
            nested: { currentPassword: "p4", city: "London", deeper: [{ Token: "t4", label: "kept" }] },
        }));

        expect(kept).toEqual({ name: "Ada", nested: { city: "London", deeper: [{ label: "kept" }] } });
    });

    test("a form's bracket-named fields are judged by the names they expand to, so user[password] is left out as a password", async () =>
    {
        const kept = await inputKeptFrom(
            harnessKeepingInput(),
            "user%5Bname%5D=Ada&user%5Bpassword%5D=p1&user%5Bnew_password%5D=p2&tokens%5B%5D=t1&tokens%5B%5D=t2",
            "application/x-www-form-urlencoded"
        );

        expect(kept).toEqual({ user: { name: "Ada" } });
    });

    test("neverFlash leaves out a field by its whole name, in any case and at any depth, beside neverFlashContaining, and keeps a name that only contains an entry", async () =>
    {
        const kept = await inputKeptFrom(harnessKeepingInput({ neverFlashContaining: ["password"], neverFlash: ["pin", "Code"] }), JSON.stringify({
            name: "Ada",
            pin: "1234",
            shipping: "London",
            new_password: "p1",
            card: { PIN: "9", opinion: "fine", code: "c1", postcode: "N1", items: [{ pin: "7", spinner: "kept" }] },
        }));

        expect(kept).toEqual({ name: "Ada", shipping: "London", card: { opinion: "fine", postcode: "N1", items: [{ spinner: "kept" }] } });
    });

    test("an application that empties both lists has passwords and tokens kept, and still never the form's _token, at any depth", async () =>
    {
        const kept = await inputKeptFrom(harnessKeepingInput({ neverFlashContaining: [], neverFlash: [] }), JSON.stringify({
            name: "Ada",
            password: "p1",
            reset_token: "t1",
            _token: "t3",
            nested: { _token: "t4", password: "p2" },
        }));

        expect(kept).toEqual({ name: "Ada", password: "p1", reset_token: "t1", nested: { password: "p2" } });
    });

    test("an application's own neverFlashContaining replaces the default: a password is kept, and a name holding the application's part is not", async () =>
    {
        const kept = await inputKeptFrom(harnessKeepingInput({ neverFlashContaining: ["Secret"] }), JSON.stringify({
            name: "Ada",
            password: "p1",
            client_secret: "s1",
            nested: { SECRET_ANSWER: "s2", city: "London" },
        }));

        expect(kept).toEqual({ name: "Ada", password: "p1", nested: { city: "London" } });
    });
});
