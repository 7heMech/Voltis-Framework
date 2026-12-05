import { describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { AllowWritesWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWritesWhileImpersonatingMiddleware";
import { RefuseWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/RefuseWhileImpersonatingMiddleware";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Read-only mode while signed in as another user, and the two route
 * middleware that change it, through the real kernel and the loader:
 * `AllowWritesWhileImpersonatingMiddleware`, a mark the loader looks
 * for in the matched route's built middleware, and
 * `RefuseWhileImpersonatingMiddleware`, which keeps a route out of
 * reach while it lasts.
 *
 * It is needed because read-only mode is what stops an impersonator
 * changing the other user's data by accident. These cases pin that every
 * method that may change something is refused before the route's own
 * middleware and handler run, that only the mark itself lets a route
 * through (never a class that looks like it, and never once a route
 * removes it), that a form's request is judged as the method it is
 * handled as, that a request that changes nothing goes on as the other
 * user, and that the refusals apply only while someone is signed in as
 * another user.
 */

const PASSWORD = "correct horse battery staple";

const ADMIN = { id: 1, email: "admin@example.test" } as const;

const ADA = { id: 2, email: "ada@example.test" } as const;

/** The methods a request may be handled as that change something, and are refused in read-only mode. */
const METHODS_THAT_MAY_CHANGE_SOMETHING: readonly string[] = ["POST", "PUT", "PATCH", "DELETE"];

/** A middleware that is not the mark, though it does what the mark does and goes by the mark's name. */
class LookalikeWritesMarkMiddleware extends Middleware
{
    public static readonly displayName: string = "AllowWritesWhileImpersonatingMiddleware";

    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return await next();
    }
}

/** A subclass of the mark, which is not the mark itself. */
class SubclassOfWritesMarkMiddleware extends AllowWritesWhileImpersonatingMiddleware
{
    public static override readonly displayName: string = "SubclassOfWritesMarkMiddleware";
}

/**
 * The Auth module with an admin the app's rule lets sign in as Ada, a
 * sign-in route, a route that starts signing in as Ada, and routes each
 * of which counts how often its handler runs and answers who the
 * request is.
 */
class ReadOnlyScenario
{
    private readonly handlerRunsByRoute: Map<string, number> = new Map();

    private constructor(public readonly wiring: AuthTestWiring) {}

    public static async create(options: AuthTestWiringOptions = {}): Promise<ReadOnlyScenario>
    {
        const wiring = await AuthTestWiring.create({
            ...options,
            allowImpersonationWhen: (signedInUser) => TestUsersTable.rowOf(signedInUser).id === ADMIN.id,
        });
        const passwordHash = await wiring.hashes.make(PASSWORD);

        wiring.database.hold(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: ADMIN.id, email: ADMIN.email, firstName: "Admin", passwordHash: passwordHash }),
            TestUsersTable.heldRow({ id: ADA.id, email: ADA.email, firstName: "Ada", passwordHash: passwordHash }),
        ]);

        const scenario = new ReadOnlyScenario(wiring);

        scenario.registerRoutes();

        return scenario;
    }

    /** A client signed in as the admin. */
    public async signedInAdmin(): Promise<SignedInClient>
    {
        return await this.wiring.signedInClient(ADMIN.email, PASSWORD);
    }

    /** A client signed in as the admin, and then signed in as Ada, read-only unless a case says otherwise. */
    public async adminSignedInAsAda(options: { readonly readOnly?: boolean } = {}): Promise<SignedInClient>
    {
        const client = await this.signedInAdmin();
        const started = await client.send("POST", "/impersonate", { json: { readOnly: options.readOnly ?? true } });

        if (started.response.status !== 204)
        {
            throw new Error(`Signing the admin in as Ada was answered with ${started.response.status}.`);
        }

        return client;
    }

    /** How many times the handler of `method` `path` has run. */
    public handlerRunsOf(method: string, path: string): number
    {
        return this.handlerRunsByRoute.get(`${method} ${path}`) ?? 0;
    }

    private registerRoutes(): void
    {
        this.wiring.signInRoute();
        this.wiring.webRoute("POST", "/impersonate", ReadOnlyScenario.impersonateAda).middleware(AllowWritesWhileImpersonatingMiddleware);

        for (const method of ["GET", ...METHODS_THAT_MAY_CHANGE_SOMETHING])
        {
            this.wiring.webRoute(method, "/unmarked", this.countingHandler(method, "/unmarked"));
            this.wiring.webRoute(method, "/marked", this.countingHandler(method, "/marked")).middleware(AllowWritesWhileImpersonatingMiddleware);
            this.wiring.webRoute(method, "/kept-out", this.countingHandler(method, "/kept-out")).middleware(RefuseWhileImpersonatingMiddleware);
        }

        this.wiring.webRoute("POST", "/mark-removed", this.countingHandler("POST", "/mark-removed"))
            .middleware(AllowWritesWhileImpersonatingMiddleware)
            .withoutMiddleware(AllowWritesWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/lookalike-mark", this.countingHandler("POST", "/lookalike-mark"))
            .middleware(LookalikeWritesMarkMiddleware);
        this.wiring.webRoute("POST", "/subclass-mark", this.countingHandler("POST", "/subclass-mark"))
            .middleware(SubclassOfWritesMarkMiddleware);

        // One path whose POST carries the mark and whose DELETE does not,
        // so which of its routes judged a request shows in the answer.
        this.wiring.webRoute("POST", "/marked-for-post-only", this.countingHandler("POST", "/marked-for-post-only"))
            .middleware(AllowWritesWhileImpersonatingMiddleware);
        this.wiring.webRoute("DELETE", "/marked-for-post-only", this.countingHandler("DELETE", "/marked-for-post-only"));

        // A route the loader does not run on: the session, and nothing of
        // the web group's auth.
        this.wiring.harness.plainRoute("GET", "/kept-out-without-loader", this.countingHandler("GET", "/kept-out-without-loader"))
            .middleware(SessionMiddleware, RefuseWhileImpersonatingMiddleware);
    }

    private countingHandler(method: string, path: string): (context: RouteContext) => HttpResponse
    {
        return (context) =>
        {
            const routeKey = `${method} ${path}`;

            this.handlerRunsByRoute.set(routeKey, (this.handlerRunsByRoute.get(routeKey) ?? 0) + 1);

            return context.response.json({
                userId: context.user === null ? null : TestUsersTable.rowOf(context.user).id,
                impersonatorId: context.auth.impersonator === null ? null : TestUsersTable.rowOf(context.auth.impersonator).id,
            });
        };
    }

    private static async impersonateAda(context: RouteContext): Promise<HttpResponse>
    {
        const input = await context.request.json<{ readOnly: boolean }>();

        await context.auth.impersonate(await Auth.findUserOrFail(ADA.id), { readOnly: input.readOnly });

        return context.response.noContent();
    }
}

AuthTestWiring.installIsolation();

describe("read-only mode — a request that would change something", () =>
{
    test.each([...METHODS_THAT_MAY_CHANGE_SOMETHING])("a %s on a route without the mark is refused with a 403 whose code is impersonation_read_only, and its handler never runs", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const refused = await admin.send(method, "/unmarked");

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonation_read_only" });
        expect(scenario.handlerRunsOf(method, "/unmarked")).toBe(0);
    });

    test.each([...METHODS_THAT_MAY_CHANGE_SOMETHING])("a %s on a route that carries AllowWritesWhileImpersonatingMiddleware runs, as the other user", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const allowed = await admin.send(method, "/marked");

        expect(allowed.response.status).toBe(200);
        expect(await allowed.response.json()).toEqual({ userId: ADA.id, impersonatorId: ADMIN.id });
        expect(scenario.handlerRunsOf(method, "/marked")).toBe(1);
    });

    test("a route whose mark was removed with withoutMiddleware() is refused: the mark counts only in the route's built middleware", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const refused = await admin.send("POST", "/mark-removed");

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonation_read_only" });
        expect(scenario.handlerRunsOf("POST", "/mark-removed")).toBe(0);
    });

    test.each([
        ["a middleware of another class that goes by the mark's name", "/lookalike-mark"],
        ["a subclass of the mark", "/subclass-mark"],
    ])("a route that carries %s is refused: only the mark itself lets a request through", async (_label, path) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const refused = await admin.send("POST", path);

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonation_read_only" });
        expect(scenario.handlerRunsOf("POST", path)).toBe(0);
    });

    test("the impersonation goes on after a refusal: the next request is still the other user", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        await admin.send("POST", "/unmarked");

        expect(await (await admin.send("GET", "/unmarked")).response.json()).toEqual({ userId: ADA.id, impersonatorId: ADMIN.id });
    });
});

describe("read-only mode — a form that names the method it is handled as", () =>
{
    test("with method spoofing on, a POST naming DELETE is refused as the DELETE it is handled as: the mark on the path's POST route does not let it through", async () =>
    {
        const scenario = await ReadOnlyScenario.create({ allowMethodSpoofing: true });
        const admin = await scenario.adminSignedInAsAda();

        const refused = await admin.send("POST", "/marked-for-post-only?_method=DELETE");

        expect([refused.context.request.sentMethod, refused.context.request.method]).toEqual(["POST", "DELETE"]);
        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonation_read_only" });
        expect([scenario.handlerRunsOf("POST", "/marked-for-post-only"), scenario.handlerRunsOf("DELETE", "/marked-for-post-only")]).toEqual([0, 0]);
    });

    test("with method spoofing on, a POST naming DELETE on a path whose DELETE route carries the mark runs that route's handler, as the other user", async () =>
    {
        const scenario = await ReadOnlyScenario.create({ allowMethodSpoofing: true });
        const admin = await scenario.adminSignedInAsAda();

        const allowed = await admin.send("POST", "/marked?_method=DELETE");

        expect(allowed.response.status).toBe(200);
        expect(await allowed.response.json()).toEqual({ userId: ADA.id, impersonatorId: ADMIN.id });
        expect([scenario.handlerRunsOf("POST", "/marked"), scenario.handlerRunsOf("DELETE", "/marked")]).toEqual([0, 1]);
    });
});

describe("read-only mode — a request that changes nothing", () =>
{
    test.each(["GET", "HEAD"])("a %s on a route without the mark runs, as the other user", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const answered = await admin.send(method, "/unmarked");

        expect(answered.response.status).toBe(200);
        expect(scenario.handlerRunsOf("GET", "/unmarked")).toBe(1);
    });

    test("a GET answers as the other user, with the impersonator behind them", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        expect(await (await admin.send("GET", "/unmarked")).response.json()).toEqual({ userId: ADA.id, impersonatorId: ADMIN.id });
    });
});

describe("read-only mode — only while someone is signed in as another user in it", () =>
{
    test.each([...METHODS_THAT_MAY_CHANGE_SOMETHING])("signed in as another user with readOnly off, a %s on a route without the mark runs, as the other user", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda({ readOnly: false });

        const allowed = await admin.send(method, "/unmarked");

        expect(allowed.response.status).toBe(200);
        expect(await allowed.response.json()).toEqual({ userId: ADA.id, impersonatorId: ADMIN.id });
    });

    test.each([...METHODS_THAT_MAY_CHANGE_SOMETHING])("a signed-in user who is signed in as nobody else sends a %s that runs", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.signedInAdmin();

        const allowed = await admin.send(method, "/unmarked");

        expect(allowed.response.status).toBe(200);
        expect(await allowed.response.json()).toEqual({ userId: ADMIN.id, impersonatorId: null });
    });

    test("a guest's request that would change something runs, since nobody is signed in as anyone", async () =>
    {
        const scenario = await ReadOnlyScenario.create();

        const allowed = await scenario.wiring.client().send("POST", "/unmarked");

        expect(allowed.response.status).toBe(200);
        expect(await allowed.response.json()).toEqual({ userId: null, impersonatorId: null });
    });

    test("the mark does nothing for a request made by nobody signed in as another user: the route runs as it would without it", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.signedInAdmin();

        const answered = await admin.send("POST", "/marked");

        expect(answered.response.status).toBe(200);
        expect(await answered.response.json()).toEqual({ userId: ADMIN.id, impersonatorId: null });
    });
});

describe("RefuseWhileImpersonatingMiddleware", () =>
{
    test("its route is refused with a 403 whose code is impersonating, for a GET, and its handler never runs", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const refused = await admin.send("GET", "/kept-out");

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonating" });
        expect(scenario.handlerRunsOf("GET", "/kept-out")).toBe(0);
    });

    // Read-only mode is off here, so the loader lets each of these
    // methods through and only this middleware can refuse them.
    test.each([...METHODS_THAT_MAY_CHANGE_SOMETHING])("its route is refused for a %s too, with read-only mode off", async (method) =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda({ readOnly: false });

        const refused = await admin.send(method, "/kept-out");

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "impersonating" });
        expect(scenario.handlerRunsOf(method, "/kept-out")).toBe(0);
    });

    test("its route runs for a signed-in user who is signed in as nobody else", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.signedInAdmin();

        const answered = await admin.send("GET", "/kept-out");

        expect(answered.response.status).toBe(200);
        expect(await answered.response.json()).toEqual({ userId: ADMIN.id, impersonatorId: null });
    });

    test("its route runs for a guest", async () =>
    {
        const scenario = await ReadOnlyScenario.create();

        const answered = await scenario.wiring.client().send("GET", "/kept-out");

        expect(answered.response.status).toBe(200);
    });

    test("on a route the loader did not run on it fails with AuthNotStartedError, naming itself, and the route's handler never runs", async () =>
    {
        const scenario = await ReadOnlyScenario.create();
        const admin = await scenario.adminSignedInAsAda();

        const failed = await admin.send("GET", "/kept-out-without-loader");
        const failureRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "HTTP"))
            .filter((record) => String((record.context as Record<string, unknown>)["error"]).includes(
                "RefuseWhileImpersonatingMiddleware was used on a route that LoadAuthenticatedUserMiddleware did not run on"
            ));

        expect(failed.response.status).toBe(500);
        expect(failureRecords).toHaveLength(1);
        expect(scenario.handlerRunsOf("GET", "/kept-out-without-loader")).toBe(0);
    });
});
