import { describe, expect, test } from "bun:test";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { AuthUnavailableError } from "@voltis/modules/Http/Auth/Errors/AuthUnavailableError";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { TestUserPreferences } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * What a request reads of who is signed in: `context.user`, and
 * `context.auth`'s `user`, `id`, `isAuthenticated`, `userOrFail()` and
 * `signInMethod`. The user a route reads is a copy that must never carry
 * the password hash or the sessions-invalidated stamp, and must never be
 * changed by the code it is handed to, so this file pins the copy's
 * columns and its freezing, a `jsonb` document's at every depth among it,
 * each read for a signed-in user and a guest, the answer's cache header,
 * and the error a context built with no auth system gives.
 */

const PASSWORD = "correct horse battery staple";

const ADA_ID = 1;

/** The columns of the test users table a user is handed out with: every one but the hash and the stamp. */
const COLUMNS_HANDED_OUT = ["createdAt", "email", "emailVerifiedAt", "firstName", "id", "lastName", "updatedAt"];

/** The `jsonb` document Ada's row holds on the table with documents: an object inside an array inside an object. */
const ADAS_PREFERENCES: TestUserPreferences = {
    theme: "dark",
    panels: [{ name: "calendar", isOpen: true }, { name: "inbox", isOpen: false }],
};

/** The `bytea` bytes Ada's row holds on the table with documents. */
const ADAS_AVATAR_BYTES: readonly number[] = [0x89, 0x50, 0x4E, 0x47, 0x00, 0xFF];

async function signIn(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.authenticate(await context.request.json<{ email: string; password: string }>());

    return context.response.json({ signInMethod: context.auth.signInMethod });
}

async function establish(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.establishSession(TestUsersTable.appBuiltUser({ id: ADA_ID }));

    return context.response.json({ signInMethod: context.auth.signInMethod });
}

/** Everything a request reads of who is signed in, with no Instant in the answer. */
function describeSignIn(context: RouteContext): HttpResponse
{
    return context.response.json({
        email: context.user === null ? null : TestUsersTable.rowOf(context.user).email,
        authUserEmail: context.auth.user === null ? null : TestUsersTable.rowOf(context.auth.user).email,
        id: context.auth.id,
        isAuthenticated: context.auth.isAuthenticated,
        signInMethod: context.auth.signInMethod,
        hasAuth: context.hasAuth(),
    });
}

/** The user's own columns, by name, as the route reading `context.user` sees them. */
function listUserColumns(context: RouteContext): HttpResponse
{
    return context.response.json({ columns: Object.keys(TestUsersTable.rowOf(context.user)).toSorted() });
}

/** A route that keeps what it read of `context.user` in `seen`, for a case to inspect after the request. */
function keepUserIn(seen: unknown[]): RouteHandler
{
    return function keepUser(context: RouteContext): HttpResponse
    {
        seen.push(context.user, context.auth.user, context.auth.userOrFail());

        return context.response.noContent();
    };
}

function answerUserOrFail(context: RouteContext): HttpResponse
{
    return context.response.json({ email: TestUsersTable.rowOf(context.auth.userOrFail()).email });
}

/** `answerUserOrFail`, keeping in `failures` what `userOrFail()` threw first, for a case to pin by its class. */
function answerUserOrFailKeepingFailureIn(failures: unknown[]): RouteHandler
{
    return function answerUserOrFailAfterKeepingFailure(context: RouteContext): HttpResponse
    {
        failures.push(FailureCapture.thrown(() => context.auth.userOrFail(), UnauthorisedException));

        return answerUserOrFail(context);
    };
}

/**
 * A route that reads `context.user` and `context.auth`, keeping in
 * `failures` what each threw and what `hasAuth()` answered, then reads
 * `context.user` again so the request fails as an app's route would.
 */
function readAuthKeepingFailuresIn(failures: unknown[]): RouteHandler
{
    return function readAuthAfterKeepingFailures(context: RouteContext): HttpResponse
    {
        failures.push(
            FailureCapture.thrown(() => context.user, AuthUnavailableError),
            FailureCapture.thrown(() => context.auth, AuthUnavailableError),
            context.hasAuth()
        );

        return context.response.json({ user: context.user });
    };
}

/** A wiring whose users table holds Ada, with the routes that read who is signed in. */
async function wiringWithAda(): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create();

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: ADA_ID, passwordHash: await wiring.hashes.make(PASSWORD) })]);
    wiring.webRoute("POST", "/sign-in", signIn);
    wiring.webRoute("POST", "/establish", establish);
    wiring.webRoute("GET", "/whoami", describeSignIn);
    wiring.webRoute("GET", "/user-or-fail", answerUserOrFail);
    wiring.authRoute("GET", "/columns", listUserColumns);

    return wiring;
}

/**
 * A wiring over the users table with documents, whose row for Ada holds
 * `ADAS_PREFERENCES` and `ADAS_AVATAR_BYTES`, with the sign-in route and
 * a route that keeps the user it read in `seen`.
 */
async function wiringWithAdasDocuments(seen: unknown[]): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create({ usersTable: TestUsersTable.withDocuments });

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({
            id: ADA_ID,
            passwordHash: await wiring.hashes.make(PASSWORD),
            preferences: ADAS_PREFERENCES,
            avatar: new Uint8Array(ADAS_AVATAR_BYTES),
        }),
    ]);
    wiring.webRoute("POST", "/sign-in", signIn);
    wiring.webRoute("GET", "/keep", keepUserIn(seen));

    return wiring;
}

AuthTestWiring.installIsolation();

describe("context.user and context.auth for a signed-in user", () =>
{
    test("a route the auth group guards answers with the signed-in user, read the same through context.user and context.auth.user", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const seen = await client.send("GET", "/whoami");

        expect(await seen.response.json()).toEqual({
            email: "ada@example.test",
            authUserEmail: "ada@example.test",
            id: ADA_ID,
            isAuthenticated: true,
            signInMethod: null,
            hasAuth: true,
        });
    });

    test("the user holds every column the table declares but the password hash and the sessions-invalidated stamp", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const columns = await client.send("GET", "/columns");

        expect(await columns.response.json()).toEqual({ columns: COLUMNS_HANDED_OUT });
    });

    test("the loader never asks the database for the password hash", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const statementsBefore = wiring.database.statements().length;

        await client.send("GET", "/columns");

        const loaderReads = wiring.database.statements().slice(statementsBefore);

        expect(loaderReads).toHaveLength(1);
        expect(loaderReads[0]?.text).not.toContain("password_hash");
    });

    test("the user is frozen: a write to it throws, and leaves it as it was for the rest of the request", async () =>
    {
        const wiring = await wiringWithAda();
        const seen: unknown[] = [];
        const client = wiring.client();

        wiring.webRoute("GET", "/keep", keepUserIn(seen));
        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
        await client.send("GET", "/keep");

        const user = seen[0] as Record<string, unknown>;

        expect(Object.isFrozen(user)).toBe(true);
        expect(FailureCapture.thrown(() =>
        {
            user["email"] = "mallory@example.test";
        }, TypeError)).toBeInstanceOf(TypeError);
        expect(FailureCapture.thrown(() =>
        {
            user["isAdmin"] = true;
        }, TypeError)).toBeInstanceOf(TypeError);
        expect([user["email"], "isAdmin" in user]).toEqual(["ada@example.test", false]);
    });

    test("context.user, context.auth.user and userOrFail() hand out one and the same object for the whole request", async () =>
    {
        const wiring = await wiringWithAda();
        const seen: unknown[] = [];
        const client = wiring.client();

        wiring.webRoute("GET", "/keep", keepUserIn(seen));
        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
        await client.send("GET", "/keep");

        expect(seen).toHaveLength(3);
        expect(seen[1]).toBe(seen[0]);
        expect(seen[2]).toBe(seen[0]);
    });

    test("a timestamp column is handed out as the Instant the row held", async () =>
    {
        const wiring = await wiringWithAda();
        const seen: unknown[] = [];
        const client = wiring.client();

        wiring.webRoute("GET", "/keep", keepUserIn(seen));
        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
        await client.send("GET", "/keep");

        const createdAt = (seen[0] as Record<string, unknown>)["createdAt"];

        expect(createdAt).toBeInstanceOf(Instant);
        expect((createdAt as Instant).equals(TestUsersTable.STORED_AT)).toBe(true);
    });

    test("userOrFail() answers the signed-in user", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const answered = await client.send("GET", "/user-or-fail");

        expect(await answered.response.json()).toEqual({ email: "ada@example.test" });
    });

    test("the answer of a route that read a signed-in user is private to caches, though the route declared it shareable", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        wiring.webRoute("GET", "/shareable-whoami", (context) => context.response
            .setHeader("Cache-Control", "public, max-age=60")
            .json({ email: TestUsersTable.rowOf(context.user).email }));
        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const answered = await client.send("GET", "/shareable-whoami");

        expect(await answered.response.json()).toEqual({ email: "ada@example.test" });
        expect(answered.response.headers.get("Cache-Control")).toBe("private, max-age=60");
    });
});

describe("context.user on a users table whose own columns hold a document and bytes", () =>
{
    test("the document is frozen at every depth: a write to it, to the array inside it, or to an object inside that array throws, and leaves it as it was", async () =>
    {
        const seen: unknown[] = [];
        const wiring = await wiringWithAdasDocuments(seen);
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
        await client.send("GET", "/keep");

        const preferences = TestUsersTable.rowWithDocumentsOf(seen[0] as AuthUser).preferences as Record<string, unknown>;
        const panels = preferences["panels"] as unknown[];
        const firstPanel = panels[0] as Record<string, unknown>;

        expect([Object.isFrozen(preferences), Object.isFrozen(panels), Object.isFrozen(firstPanel)]).toEqual([true, true, true]);
        expect(FailureCapture.thrown(() =>
        {
            preferences["theme"] = "light";
        }, TypeError)).toBeInstanceOf(TypeError);
        expect(FailureCapture.thrown(() =>
        {
            panels.push({ name: "admin", isOpen: true });
        }, TypeError)).toBeInstanceOf(TypeError);
        expect(FailureCapture.thrown(() =>
        {
            firstPanel["isOpen"] = false;
        }, TypeError)).toBeInstanceOf(TypeError);
        expect(preferences).toEqual(ADAS_PREFERENCES);
    });

    test("the bytes, which cannot be frozen, are handed out as the bytes the row held, and the user is still read", async () =>
    {
        const seen: unknown[] = [];
        const wiring = await wiringWithAdasDocuments(seen);
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const kept = await client.send("GET", "/keep");
        const avatar = TestUsersTable.rowWithDocumentsOf(seen[0] as AuthUser).avatar;

        expect(kept.response.status).toBe(204);
        expect(avatar).toBeInstanceOf(Uint8Array);
        expect(Array.from(avatar ?? [])).toEqual([...ADAS_AVATAR_BYTES]);
    });
});

describe("context.auth.signInMethod", () =>
{
    test.each([
        { label: "a password sign-in", path: "/sign-in", body: { email: "ada@example.test", password: PASSWORD }, method: SignInMethod.Password },
        { label: "establishSession()", path: "/establish", body: {}, method: SignInMethod.Direct },
    ])("names how $label signed the user in, on the request that did it", async ({ path, body, method }) =>
    {
        const wiring = await wiringWithAda();

        const signedIn = await wiring.client().send("POST", path, { json: body });

        expect(await signedIn.response.json()).toEqual({ signInMethod: method });
    });

    test("is null on a later request of the same session, which signed nobody in", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const later = await client.send("GET", "/whoami");

        expect(await later.response.json()).toMatchObject({ isAuthenticated: true, signInMethod: null });
    });
});

describe("context.user and context.auth for a guest", () =>
{
    test("a guest reads no user, no id and not authenticated, on a route whose sign-in state has started", async () =>
    {
        const wiring = await wiringWithAda();

        const seen = await wiring.client().send("GET", "/whoami");

        expect(await seen.response.json()).toEqual({
            email: null,
            authUserEmail: null,
            id: null,
            isAuthenticated: false,
            signInMethod: null,
            hasAuth: true,
        });
    });

    test("userOrFail() throws UnauthorisedException for a guest, which the default handler answers with a 401", async () =>
    {
        const wiring = await wiringWithAda();
        const failures: unknown[] = [];

        wiring.webRoute("GET", "/user-or-fail-kept", answerUserOrFailKeepingFailureIn(failures));

        const refused = await wiring.client().send("GET", "/user-or-fail-kept");

        expect(failures[0]).toBeInstanceOf(UnauthorisedException);
        expect(refused.response.status).toBe(401);
    });
});

describe("a context built with no auth system", () =>
{
    test("context.user and context.auth throw AuthUnavailableError, and the request is answered 500 with nothing of the server", async () =>
    {
        // A kernel run without the Auth module: the server gives each
        // request's context no auth binding.
        const harness = SessionKernelHarness.create();
        const failures: unknown[] = [];

        harness.plainRoute("GET", "/whoami", readAuthKeepingFailuresIn(failures));

        const answered = await harness.send("/whoami", { headers: { Accept: "application/json" } });
        const body = await answered.response.text();

        expect(failures.slice(0, 2).map((failure) => (failure as AuthUnavailableError).message.slice(0, 12))).toEqual(["context.user", "context.auth"]);
        expect(failures[2]).toBe(false);
        expect(answered.response.status).toBe(500);
        expect(body).not.toContain("AuthUnavailable");
        expect(body).not.toContain("auth system");
    });
});
