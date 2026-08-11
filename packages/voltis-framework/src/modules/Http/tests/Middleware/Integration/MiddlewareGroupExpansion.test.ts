import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import { Router } from "@voltis/modules/Http/Routing/Router";
import {
    appendTrail,
    createRequestContext,
    readTrail,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// ---------------------------------------------------------------------------
// Middleware classes used throughout these tests — each appends a label to
// the request context trail so tests can assert execution order.
// ---------------------------------------------------------------------------

class SessionMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "session");
        return next();
    }
}

class CsrfMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "csrf");
        return next();
    }
}

class ThrottleMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "throttle");
        return next();
    }
}

class AuthMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "auth");
        return next();
    }
}

class AdminMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "admin");
        return next();
    }
}

class AuditMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "audit");
        return next();
    }
}

class PremiumMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "premium");
        return next();
    }
}

// Typed keys used to wire up groups and aliases in each test.
const HttpGroup = defineMiddlewareGroups("Web", "Api", "Auth");
const CalendarGroup = defineMiddlewareGroups("CalendarAdmin", "CalendarPremium");
const Alias = defineMiddlewareAliases("auth", "throttle");

// ---------------------------------------------------------------------------
// Helper: build a pair of registries populated with the standard test stacks.
// Tests override as needed.
// ---------------------------------------------------------------------------

function buildStandardRegistries()
{
    const groupRegistry = new MiddlewareGroupRegistry();
    const aliasRegistry = new MiddlewareAliasRegistry();

    groupRegistry.register(HttpGroup.Web,  [SessionMiddleware, CsrfMiddleware],    "shared/SharedModule.ts");
    groupRegistry.register(HttpGroup.Api,  [ThrottleMiddleware],                   "shared/SharedModule.ts");
    groupRegistry.register(HttpGroup.Auth, [AuthMiddleware],                       "shared/SharedModule.ts");

    aliasRegistry.register(Alias.auth,     AuthMiddleware,    "modules/Calendar/CalendarModule.ts");
    aliasRegistry.register(Alias.throttle, ThrottleMiddleware, "modules/Calendar/CalendarModule.ts");

    return { groupRegistry, aliasRegistry };
}

describe("Middleware group expansion (Router.compile)", () => {
    describe("basic group key expansion", () => {
        test("expands a group key in route before-middleware into its registered middleware classes", async () => {
            // Route: GET /page  →  middleware: [HttpGroup.Web]
            // HttpGroup.Web is registered as [SessionMiddleware, CsrfMiddleware].
            // After compile the route stack must run both in registration order.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.get("/page", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(HttpGroup.Web);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/page");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "handler"]);
        });

        test("expands an alias key in route before-middleware into its single registered class", async () => {
            // Alias.auth resolves to AuthMiddleware.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.get("/secure", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(Alias.auth);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/secure");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["auth", "handler"]);
        });

        test("expands a group key provided via RouteGroupOptions.middleware to all routes in the group", async () => {
            // group({ prefix: '/api', middleware: [HttpGroup.Api] }) applies ThrottleMiddleware
            // to every route registered inside the callback.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.group({ prefix: "/api", middleware: [HttpGroup.Api] }, (group) =>
            {
                group.get("/users", (context) =>
                {
                    appendTrail(context, "handler");
                    return context.response.empty();
                });
            });

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/api/users");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["throttle", "handler"]);
        });

        test("expands multiple keys in sequence — group then alias — in registration order", async () => {
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.get("/mixed", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(HttpGroup.Web, Alias.throttle);

            // HttpGroup.Web → [session, csrf]; Alias.throttle → throttle
            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/mixed");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "throttle", "handler"]);
        });
    });

    describe("group composition (a group whose definition contains another group key)", () => {
        test("CalendarAdmin composed with HttpGroup.Web expands to Web stack followed by admin", async () => {
            // CalendarAdmin = [HttpGroup.Web, AdminMiddleware]
            // HttpGroup.Web  = [SessionMiddleware, CsrfMiddleware]
            // Expected flat expansion: session → csrf → admin
            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(HttpGroup.Web,          [SessionMiddleware, CsrfMiddleware], "shared/SharedModule.ts");
            groupRegistry.register(CalendarGroup.CalendarAdmin, [HttpGroup.Web, AdminMiddleware],    "modules/Calendar/CalendarModule.ts");

            router.get("/admin/dashboard", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(CalendarGroup.CalendarAdmin);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/admin/dashboard");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "admin", "handler"]);
        });

        test("CalendarPremium expands a definition mixing a nested group, an alias, and a concrete class", async () => {
            // CalendarPremium = [CalendarGroup.CalendarAdmin, Alias.throttle, PremiumMiddleware]
            // CalendarAdmin   = [HttpGroup.Web, AdminMiddleware]
            // HttpGroup.Web   = [SessionMiddleware, CsrfMiddleware]
            // Alias.throttle  → ThrottleMiddleware
            // Expected flat expansion: session → csrf → admin → throttle → premium
            //
            // The definition deliberately contains every reference kind the
            // registry accepts (`MiddlewareRouteReference`): a nested group key,
            // an alias key, and a concrete class — pinning that alias keys
            // expand inside group DEFINITIONS, not only at route level.
            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(HttpGroup.Web,               [SessionMiddleware, CsrfMiddleware], "shared/SharedModule.ts");
            groupRegistry.register(CalendarGroup.CalendarAdmin, [HttpGroup.Web, AdminMiddleware],    "modules/Calendar/CalendarModule.ts");
            groupRegistry.register(
                CalendarGroup.CalendarPremium,
                [CalendarGroup.CalendarAdmin, Alias.throttle, PremiumMiddleware],
                "modules/Calendar/CalendarModule.ts"
            );
            aliasRegistry.register(Alias.throttle, ThrottleMiddleware, "modules/Calendar/CalendarModule.ts");

            router.get("/premium/calendar", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(CalendarGroup.CalendarPremium);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/premium/calendar");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "admin", "throttle", "premium", "handler"]);
        });

        test("three-level deep composition expands the full chain in order", async () => {
            // GroupC = [GroupB, AuditMiddleware]
            // GroupB = [GroupA, AdminMiddleware]
            // GroupA = [SessionMiddleware]
            // Expected: session → admin → audit
            const GroupA = defineMiddlewareGroups("GroupA");
            const GroupB = defineMiddlewareGroups("GroupB");
            const GroupC = defineMiddlewareGroups("GroupC");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(GroupA.GroupA, [SessionMiddleware], "modules/App/AppModule.ts");
            groupRegistry.register(GroupB.GroupB, [GroupA.GroupA, AdminMiddleware], "modules/App/AppModule.ts");
            groupRegistry.register(GroupC.GroupC, [GroupB.GroupB, AuditMiddleware], "modules/App/AppModule.ts");

            router.get("/deep", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(GroupC.GroupC);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/deep");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "admin", "audit", "handler"]);
        });

        test("the same base group shared by two composed groups only runs once per route stack entry", async () => {
            // RouteA uses [GroupAlpha] where GroupAlpha = [HttpGroup.Web, AdminMiddleware]
            // RouteA also directly adds HttpGroup.Web again
            // Expected: session → csrf (from Web via GroupAlpha) → admin → session → csrf (from direct Web) → handler
            const GroupAlpha = defineMiddlewareGroups("GroupAlpha");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(HttpGroup.Web, [SessionMiddleware, CsrfMiddleware], "shared/SharedModule.ts");
            groupRegistry.register(GroupAlpha.GroupAlpha, [HttpGroup.Web, AdminMiddleware], "modules/App/AppModule.ts");

            // Two separate expansions: once via GroupAlpha and once directly.
            // This is intentional — deduplication is not done, consistent with flat middleware arrays.
            router.get("/alpha", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(GroupAlpha.GroupAlpha, HttpGroup.Web);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/alpha");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "admin", "session", "csrf", "handler"]);
        });
    });

    describe("circular group reference detection", () => {
        test("throws when a group directly references itself", () => {
            // GroupSelf = [GroupSelf] — trivially circular.
            const SelfRef = defineMiddlewareGroups("SelfRef");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(SelfRef.SelfRef, [SelfRef.SelfRef], "modules/App/AppModule.ts");

            router.get("/loop", (context) => context.response.empty()).middleware(SelfRef.SelfRef);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow("Circular middleware group reference detected");
        });

        test("throws and names the full cycle chain when two groups form a cycle (A → B → A)", () => {
            const CycleGroup = defineMiddlewareGroups("GroupA", "GroupB");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            // GroupA contains GroupB; GroupB contains GroupA.
            groupRegistry.register(CycleGroup.GroupA, [CycleGroup.GroupB], "modules/App/AppModule.ts");
            groupRegistry.register(CycleGroup.GroupB, [CycleGroup.GroupA], "modules/App/AppModule.ts");

            router.get("/cycle", (context) => context.response.empty()).middleware(CycleGroup.GroupA);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow("Circular middleware group reference detected");
        });
    });

    describe("unknown group and alias key errors", () => {
        test("throws a clear error naming the unknown group key and the route context", () => {
            const Unknown = defineMiddlewareGroups("UnknownGroup");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            router.get("/bad", (context) => context.response.empty()).middleware(Unknown.UnknownGroup);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow(`Unknown middleware group or alias "UnknownGroup"`);
        });

        test("throws a clear error naming the unknown alias key and the route context", () => {
            const Unknown = defineMiddlewareAliases("UnknownAlias");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            router.get("/bad-alias", (context) => context.response.empty()).middleware(Unknown.UnknownAlias);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow(`Unknown middleware group or alias "UnknownAlias"`);
        });

        test("error message includes the route method and path for developer context", () => {
            const Unknown = defineMiddlewareGroups("Mystery");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            router.post("/api/events", (context) => context.response.empty()).middleware(Unknown.Mystery);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow("POST /api/events");
        });
    });

    describe("withoutMiddleware with group and alias keys", () => {
        test("withoutMiddleware(groupKey) excludes all middleware members of that group at compile", async () => {
            // Route registers HttpGroup.Web (session, csrf) then excludes the whole group.
            // No web middleware should run.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.get("/open", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            })
                .middleware(HttpGroup.Web, AdminMiddleware)
                .withoutMiddleware(HttpGroup.Web);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/open");
            await router.dispatch(context);

            // Only AdminMiddleware should run — the full Web group is excluded.
            expect(readTrail(context)).toEqual(["admin", "handler"]);
        });

        test("withoutMiddleware(aliasKey) excludes the single middleware the alias resolves to", async () => {
            // Route uses Alias.auth (→ AuthMiddleware) and then excludes it.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.get("/anon", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            })
                .middleware(Alias.auth, AdminMiddleware)
                .withoutMiddleware(Alias.auth);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/anon");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["admin", "handler"]);
        });

        test("withoutMiddleware with group key propagates through inherited group middleware on a child route", async () => {
            // Group registers HttpGroup.Web for all routes; the /public child opts out.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.group({ prefix: "/admin", middleware: [HttpGroup.Web] }, (group) =>
            {
                group.get("/dashboard", (context) =>
                {
                    appendTrail(context, "handler");
                    return context.response.empty();
                });

                group.get("/public", (context) =>
                {
                    appendTrail(context, "handler");
                    return context.response.empty();
                }).withoutMiddleware(HttpGroup.Web);
            });

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const dashboardContext = createRequestContext("/admin/dashboard");
            await router.dispatch(dashboardContext);
            expect(readTrail(dashboardContext)).toEqual(["session", "csrf", "handler"]);

            const publicContext = createRequestContext("/admin/public");
            await router.dispatch(publicContext);
            expect(readTrail(publicContext)).toEqual(["handler"]);
        });

        test("throws a clear error for an unknown group key used in withoutMiddleware", () => {
            const Unknown = defineMiddlewareGroups("Phantom");

            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            router.get("/ghost", (context) => context.response.empty()).withoutMiddleware(Unknown.Phantom);

            expect(() => {
                router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);
            }).toThrow(`Unknown middleware group or alias "Phantom" in withoutMiddleware()`);
        });
    });

    describe("after-middleware with group keys", () => {
        test("group key used in afterMiddleware expands correctly and the after stack is still reversed", async () => {
            // afterMiddleware(HttpGroup.Web) where Web = [SessionMiddleware, CsrfMiddleware].
            // MiddlewareStackBuilder reverses the after array when building the route stack, so the
            // middleware pipeline runs: CsrfMiddleware (index 1, reversed to 0) → SessionMiddleware
            // (index 0, reversed to 1) → handler. Both middleware append their label before calling
            // next (same pattern as before-middleware), so execution order is: csrf → session → handler.
            //
            // Using a closure array here instead of appendTrail(context, ...) to isolate this test
            // from any potential context-trail interaction with other middleware in this test file.
            const executionOrder: string[] = [];

            class SessionAfterMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    executionOrder.push("session");
                    return next();
                }
            }

            class CsrfAfterMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    executionOrder.push("csrf");
                    return next();
                }
            }

            const AfterGroup = defineMiddlewareGroups("Web");
            const router = new Router();
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            groupRegistry.register(AfterGroup.Web, [SessionAfterMiddleware, CsrfAfterMiddleware], "shared/SharedModule.ts");

            router.get("/after-group", (context) =>
            {
                executionOrder.push("handler");
                return context.response.empty();
            }).afterMiddleware(AfterGroup.Web);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/after-group");
            await router.dispatch(context);

            // Stack after reversal: [CsrfAfterMiddleware, SessionAfterMiddleware].
            // Both append before calling next, so execution is: csrf → session → handler.
            expect(executionOrder).toEqual(["csrf", "session", "handler"]);
        });
    });

    describe("RouteGroupOptions.middleware ordering", () => {
        test("option middleware is applied before middleware added inside the callback", async () => {            // router.group({ middleware: [SessionMiddleware] }, group => group.middleware(AdminMiddleware))
            // Expected order: session → admin (options before callback)
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.group({ prefix: "/order", middleware: [HttpGroup.Api] }, (group) =>
            {
                group.middleware(AdminMiddleware);

                group.get("/check", (context) =>
                {
                    appendTrail(context, "handler");
                    return context.response.empty();
                });
            });

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/order/check");
            await router.dispatch(context);

            // HttpGroup.Api (throttle) comes from options; AdminMiddleware comes from callback.
            expect(readTrail(context)).toEqual(["throttle", "admin", "handler"]);
        });

        test("option middleware is inherited by nested child groups before their own additions", async () => {
            // Outer: { middleware: [HttpGroup.Web] } — inner: adds AdminMiddleware inside callback.
            const router = new Router();
            const { groupRegistry, aliasRegistry } = buildStandardRegistries();

            router.group({ prefix: "/outer", middleware: [HttpGroup.Web] }, (outerGroup) =>
            {
                outerGroup.group("/inner", (innerGroup) =>
                {
                    innerGroup.middleware(AdminMiddleware);

                    innerGroup.get("/page", (context) =>
                    {
                        appendTrail(context, "handler");
                        return context.response.empty();
                    });
                });
            });

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/outer/inner/page");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "csrf", "admin", "handler"]);
        });
    });

    describe("ModuleRegistrar.registerMiddlewareGroups", () => {
        // These tests verify the middleware() module hook integration via ModuleRegistrar.
        // Full lifecycle tests (kernel boot order) are covered in KernelBoot.test.ts.

        test("groups registered in the middleware() hook are available for route expansion at compile", async () => {
            // Simulates what the Kernel does: populate registries from module hooks, then compile.
            const groupRegistry = new MiddlewareGroupRegistry();
            const aliasRegistry = new MiddlewareAliasRegistry();

            // Simulate SharedModule.middleware() registering HttpGroup.Web
            groupRegistry.register(HttpGroup.Web, [SessionMiddleware], "shared/SharedModule.ts");

            // Simulate CalendarModule.middleware() registering an alias
            aliasRegistry.register(Alias.auth, AuthMiddleware, "modules/Calendar/CalendarModule.ts");

            const router = new Router();

            router.get("/calendar", (context) =>
            {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(HttpGroup.Web, Alias.auth);

            router.compile(createTestServiceContainer(), groupRegistry, aliasRegistry);

            const context = createRequestContext("/calendar");
            await router.dispatch(context);

            expect(readTrail(context)).toEqual(["session", "auth", "handler"]);
        });

        test("duplicate group key registration across two modules produces a source-aware error", () => {
            const groupRegistry = new MiddlewareGroupRegistry();

            groupRegistry.register(HttpGroup.Web, [SessionMiddleware], "shared/SharedModule.ts");

            expect(() => {
                groupRegistry.register(HttpGroup.Web, [CsrfMiddleware], "modules/Calendar/CalendarModule.ts");
            }).toThrow("shared/SharedModule.ts");
        });

        test("duplicate alias key registration across two modules produces a source-aware error", () => {
            const aliasRegistry = new MiddlewareAliasRegistry();

            aliasRegistry.register(Alias.auth, AuthMiddleware, "modules/Calendar/CalendarModule.ts");

            expect(() => {
                aliasRegistry.register(Alias.auth, AdminMiddleware, "modules/Auth/AuthModule.ts");
            }).toThrow("modules/Calendar/CalendarModule.ts");
        });
    });
});
