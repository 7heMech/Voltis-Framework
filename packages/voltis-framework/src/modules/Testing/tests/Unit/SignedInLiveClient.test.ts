import { afterEach, describe, expect, test } from "bun:test";

import { SignedInLiveClient } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import type { LiveWhoAmI } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import type { SessionLiveAnswer } from "#voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { LiveServerAddress } from "#voltis/modules/Testing/Internal/Session/SessionLiveBrowser";

/**
 * The client the Auth module's live suites sign users in and race
 * requests with. It is tested here against a small Bun server standing
 * in for the app, with no database. A client that sent the wrong cookie
 * or token, or a copy that went on sharing what the first client's
 * answers set, would let a race case send its racing request with the
 * session as it stood after the change rather than before it, and pass
 * without racing anything. Its statics sign users up and in for every
 * auth live suite, so one that sent the wrong form, read a refusal as a
 * sign-in, or handed back a client that holds no session would let a
 * case pass on a user it never made or signed in. Its reads of who a
 * request acted as decide every case that expects a guest, so one that
 * sent another session's cookie, or read a refusal or another route's
 * answer as a guest, would let such a case pass on a request that never
 * reached the page.
 */

/** One request the stub server saw: its method, its path, and the session cookie and the CSRF token it carried. */
type SeenRequest = {
    readonly method: string;
    readonly path: string;
    readonly cookie: string | null;
    readonly csrfToken: string | null;
};

let stubServer: ReturnType<typeof Bun.serve> | null = null;

/**
 * A server that answers every request with no content, setting the
 * session cookie and the CSRF token the request's query names in
 * `cookie` and `token`, and nothing when the query names none. The
 * token route answers with the cookie `guest` and the token `guest-token`.
 */
function serveStub(): { readonly address: LiveServerAddress; readonly seen: SeenRequest[] }
{
    const seen: SeenRequest[] = [];

    stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: function (request: Request): Response
        {
            const url = new URL(request.url);
            const isTokenRoute = url.pathname === SignedInLiveClient.CSRF_TOKEN_PATH;
            const answeredCookie = isTokenRoute ? "guest" : url.searchParams.get("cookie");
            const answeredToken = isTokenRoute ? "guest-token" : url.searchParams.get("token");
            const headers = new Headers();

            seen.push({
                method: request.method,
                path: url.pathname,
                cookie: request.headers.get("Cookie"),
                csrfToken: request.headers.get("X-CSRF-Token"),
            });

            if (answeredCookie !== null)
            {
                headers.append("Set-Cookie", `user_session=${answeredCookie}; Path=/; HttpOnly`);
            }

            if (answeredToken !== null)
            {
                headers.set("X-CSRF-Token", answeredToken);
            }

            return new Response(null, { status: 204, headers: headers });
        },
    });

    return { address: { baseUrl: `http://127.0.0.1:${stubServer.port}` }, seen: seen };
}

/** One write the sign-in stub saw: its path, and the JSON body it carried. */
type SeenForm = {
    readonly path: string;
    readonly body: unknown;
};

/**
 * A server answering the auth live app's `/sign-up` and `/sign-in` the
 * way the app does: a sign-up with any address but `taken@example.test`
 * answers `201` with the id `7` and a signed-in session's cookie, and a
 * sign-in answers `200` with that cookie for the password `right
 * password` and `422` for any other. The token route answers as
 * `serveStub()`'s does.
 */
function serveSignInStub(): { readonly address: LiveServerAddress; readonly seenForms: SeenForm[] }
{
    const seenForms: SeenForm[] = [];

    stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async function (request: Request): Promise<Response>
        {
            const path = new URL(request.url).pathname;

            if (path === SignedInLiveClient.CSRF_TOKEN_PATH)
            {
                return new Response(null, { status: 204, headers: { "Set-Cookie": "user_session=guest; Path=/", "X-CSRF-Token": "guest-token" } });
            }

            const body = await request.json() as Record<string, unknown>;
            const isAccepted = path === SignedInLiveClient.SIGN_UP_PATH ? body["email"] !== "taken@example.test" : body["password"] === "right password";

            seenForms.push({ path: path, body: body });

            if (isAccepted === false)
            {
                return Response.json({ code: "validation_failed" }, { status: 422 });
            }

            return Response.json({ id: 7 }, {
                status: path === SignedInLiveClient.SIGN_UP_PATH ? 201 : 200,
                headers: { "Set-Cookie": "user_session=signed-in; Path=/" },
            });
        },
    });

    return { address: { baseUrl: `http://127.0.0.1:${stubServer.port}` }, seenForms: seenForms };
}

/** Ada, as the who-am-I stub answers the session whose cookie is `user_session=ada`. */
const ADA_WHO_AM_I: LiveWhoAmI = {
    user: { id: "7", email: "ada@example.test" },
    impersonator: null,
    isAuthenticated: true,
    isImpersonating: false,
};

/**
 * A server answering the auth live app's `/me` the way the app does:
 * as Ada for a request carrying the cookie `user_session=ada`, and as a
 * guest for any other, recording the cookie each request carried. Each
 * answer sets the cookie `user_session=ada`, as a sign-in's would.
 */
function serveWhoAmIStub(): { readonly address: LiveServerAddress; readonly seenCookies: (string | null)[] }
{
    const seenCookies: (string | null)[] = [];

    stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: function (request: Request): Response
        {
            const cookie = request.headers.get("Cookie");

            seenCookies.push(cookie);

            return Response.json(cookie === "user_session=ada" ? ADA_WHO_AM_I : SignedInLiveClient.GUEST, {
                headers: { "Set-Cookie": "user_session=ada; Path=/" },
            });
        },
    });

    return { address: { baseUrl: `http://127.0.0.1:${stubServer.port}` }, seenCookies: seenCookies };
}

/** An answer of `status` with `body`. */
function answer(status: number, body: string): SessionLiveAnswer
{
    return { status: status, headers: new Headers(), setCookies: [], body: body };
}

describe("SignedInLiveClient", () =>
{
    afterEach(async () =>
    {
        await stubServer?.stop(true);
        stubServer = null;
    });

    test("it asks the token route before its first write, and sends the session cookie and the token that route set", async () =>
    {
        const { address, seen } = serveStub();
        const client = new SignedInLiveClient(address);

        await client.send("POST", "/sign-in");

        expect(seen).toEqual([
            { method: "GET", path: SignedInLiveClient.CSRF_TOKEN_PATH, cookie: null, csrfToken: null },
            { method: "POST", path: "/sign-in", cookie: "user_session=guest", csrfToken: "guest-token" },
        ]);
    });

    test("copyWithSameCookieAndToken() starts from the cookie and the token the client holds now, and asks the token route for nothing", async () =>
    {
        const { address, seen } = serveStub();
        const client = new SignedInLiveClient(address);

        await client.send("POST", "/sign-in?cookie=signed-in&token=signed-in-token");

        const copy = client.copyWithSameCookieAndToken();
        const seenBeforeTheCopy = seen.length;

        await copy.send("POST", "/write");

        expect([copy.cookie, copy.csrfToken]).toEqual(["user_session=signed-in", "signed-in-token"]);
        expect(seen.slice(seenBeforeTheCopy)).toEqual([
            { method: "POST", path: "/write", cookie: "user_session=signed-in", csrfToken: "signed-in-token" },
        ]);
    });

    test("after the copy, each client keeps only what its own answers set, so a copy still sends the session as it was when it was made", async () =>
    {
        const { address } = serveStub();
        const client = new SignedInLiveClient(address);

        await client.send("POST", "/sign-in?cookie=signed-in&token=signed-in-token");

        const copy = client.copyWithSameCookieAndToken();

        await client.send("POST", "/change-password?cookie=after-change&token=after-change-token");

        expect([client.cookie, client.csrfToken]).toEqual(["user_session=after-change", "after-change-token"]);
        expect([copy.cookie, copy.csrfToken]).toEqual(["user_session=signed-in", "signed-in-token"]);
    });

    test("a copy of a client that holds no token yet holds none either, and asks the token route before its first write", async () =>
    {
        const { address, seen } = serveStub();
        const copy = new SignedInLiveClient(address).copyWithSameCookieAndToken();

        await copy.send("POST", "/sign-in");

        expect(seen.map((request) => request.path)).toEqual([SignedInLiveClient.CSRF_TOKEN_PATH, "/sign-in"]);
        expect(copy.csrfToken).toBe("guest-token");
    });

    test("signedUp() sends the sign-up form from a new client, with Ada as the first name when none is given, and answers that client, signed in, with the new user's id as text", async () =>
    {
        const { address, seenForms } = serveSignInStub();

        const { client, userId } = await SignedInLiveClient.signedUp(address, "ada@example.test", "right password");
        const grace = await SignedInLiveClient.signedUp(address, "grace@example.test", "right password", { firstName: "Grace" });

        expect(seenForms).toEqual([
            { path: SignedInLiveClient.SIGN_UP_PATH, body: { email: "ada@example.test", password: "right password", firstName: "Ada" } },
            { path: SignedInLiveClient.SIGN_UP_PATH, body: { email: "grace@example.test", password: "right password", firstName: "Grace" } },
        ]);
        expect([userId, client.cookie, grace.client === client]).toEqual(["7", "user_session=signed-in", false]);
    });

    test("signedUp() fails loud, naming the address and the answer, when the sign-up is refused", async () =>
    {
        const { address } = serveSignInStub();

        await expect(SignedInLiveClient.signedUp(address, "taken@example.test", "right password"))
            .rejects.toThrow('signing taken@example.test up answered 422: {"code":"validation_failed"}');
    });

    test("signedIn() answers a new client holding the signed-in session, and fails loud, naming the address and the answer, when the sign-in is refused", async () =>
    {
        const { address, seenForms } = serveSignInStub();

        const client = await SignedInLiveClient.signedIn(address, "ada@example.test", "right password");

        expect(seenForms).toEqual([{ path: SignedInLiveClient.SIGN_IN_PATH, body: { email: "ada@example.test", password: "right password" } }]);
        expect(client.cookie).toBe("user_session=signed-in");
        await expect(SignedInLiveClient.signedIn(address, "ada@example.test", "wrong password"))
            .rejects.toThrow('signing ada@example.test in answered 422: {"code":"validation_failed"}');
    });

    test("signsIn() answers whether the credentials sign in, and attemptSignIn() hands back the answer to the credentials exactly as given, a field left out included", async () =>
    {
        const { address, seenForms } = serveSignInStub();

        expect([
            await SignedInLiveClient.signsIn(address, "ada@example.test", "right password"),
            await SignedInLiveClient.signsIn(address, "ada@example.test", "wrong password"),
        ]).toEqual([true, false]);

        const refused = await SignedInLiveClient.attemptSignIn(address, { email: "ada@example.test" });

        expect([refused.status, JSON.parse(refused.body)]).toEqual([422, { code: "validation_failed" }]);
        expect(seenForms.at(-1)).toEqual({ path: SignedInLiveClient.SIGN_IN_PATH, body: { email: "ada@example.test" } });
    });

    test("whoAmI() reads who /me says the client's session is, sending the cookie the client holds at the time", async () =>
    {
        const { address, seenCookies } = serveWhoAmIStub();
        const client = new SignedInLiveClient(address);

        const beforeAnyCookie = await client.whoAmI();
        const onceTheCookieIsSet = await client.whoAmI();

        expect([beforeAnyCookie, onceTheCookieIsSet]).toEqual([SignedInLiveClient.GUEST, ADA_WHO_AM_I]);
        expect(seenCookies).toEqual([null, "user_session=ada"]);
    });

    test("whoCarries() reads who /me says a request carrying the cookie given is, and sends that cookie alone", async () =>
    {
        const { address, seenCookies } = serveWhoAmIStub();

        expect(await SignedInLiveClient.whoCarries(address, "user_session=ada")).toEqual(ADA_WHO_AM_I);
        expect(await SignedInLiveClient.whoCarries(address, null)).toEqual(SignedInLiveClient.GUEST);
        expect(seenCookies).toEqual(["user_session=ada", null]);
    });

    test("whoAmIOf() reads who a /me answer says the request acted as, a guest included", () =>
    {
        expect(SignedInLiveClient.whoAmIOf(answer(200, JSON.stringify(ADA_WHO_AM_I)))).toEqual(ADA_WHO_AM_I);
        expect(SignedInLiveClient.whoAmIOf(answer(200, JSON.stringify(SignedInLiveClient.GUEST)))).toEqual(SignedInLiveClient.GUEST);
    });

    test.each([
        { label: "a refusal", status: 401, body: JSON.stringify({ code: "unauthorised" }) },
        { label: "another route's answer", status: 200, body: JSON.stringify({ id: "7" }) },
        { label: "an answer with no body", status: 200, body: "null" },
    ])("whoAmIOf() fails loud for $label, naming its status and body, so a request that never reached /me is never read as a guest", ({ status, body }) =>
    {
        expect(() => SignedInLiveClient.whoAmIOf(answer(status, body)))
            .toThrow(`an answer saying who the request acted as was expected, and this one is ${status}: ${body}`);
    });
});
