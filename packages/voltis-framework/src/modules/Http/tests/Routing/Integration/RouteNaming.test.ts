import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { InvalidRouteNameError } from "#voltis/modules/Http/Routing/Errors/InvalidRouteNameError";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Integration coverage for the `.name(...)` builder → `router.compile()` →
 * `router.namedRouteRegistry()` path: the public route-authoring surface a user
 * actually drives, end to end, rather than a hand-built `RouteDefinition[]` fed
 * straight to `NamedRouteRegistry.build`.
 *
 * What is exercised here:
 *   - a named route registered via the builder is addressable by its resolved
 *     full name after compile,
 *   - group `name` prefixes are prepended to child route names,
 *   - nested groups accumulate prefixes (admin.users.index),
 *   - `.name(...)` is order-independent with the other builder methods,
 *   - `.name(...)` after compile is rejected by the mutation-after-compile guard,
 *   - an unnamed route inside a named group never becomes addressable.
 *
 * The registry's own lookup edge cases (DuplicateRouteNameError, requireByName
 * throwing for an arbitrary missing name) and URL materialisation are covered by
 * dedicated suites and are deliberately out of scope here.
 */

// A handler that satisfies the RouteHandler signature without producing a real
// response — these tests never dispatch, they only inspect the compiled named
// route registry, so the body is irrelevant.
const noopHandler = (() => undefined) as unknown as RouteHandler;

// A real (no-op) middleware used solely to prove `.name()` is order-independent
// with `.middleware()`. A class reference is a valid MiddlewareRouteReference —
// unlike a raw string, which is not — so a route carrying it compiles cleanly.
class OrderingProbeMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

describe("Named routes: builder → compile → namedRouteRegistry()", () => {
    describe("a root-level named route lands in the registry under its own name", () => {
        test("router.get(path).name('users.show') is addressable by 'users.show' after compile", () => {
            const router = new Router();

            router.get("/users/:id", noopHandler).name("users.show");
            router.compile(createTestServiceContainer());

            const entry = router.namedRouteRegistry().requireByName("users.show");

            expect(entry.name).toBe("users.show");
            expect(entry.path).toBe("/users/:id");
            expect(entry.method).toBe(HttpMethod.GET);
        });

        test("the registered name is the exact string passed to .name(), with no implicit prefixing at the root", () => {
            const router = new Router();

            router.post("/login", noopHandler).name("login");
            router.compile(createTestServiceContainer());

            // A root-level route has no group namePrefix, so its addressable
            // name must be precisely "login" — not ".login" or "login." or any
            // accidental dot artefact from the merge helper.
            expect(router.namedRouteRegistry().has("login")).toBe(true);
            expect(router.namedRouteRegistry().requireByName("login").name).toBe("login");
        });

        test("the HTTP method recorded in the entry matches the verb the route was registered under", () => {
            const router = new Router();

            router.delete("/sessions/:id", noopHandler).name("sessions.destroy");
            router.compile(createTestServiceContainer());

            expect(router.namedRouteRegistry().requireByName("sessions.destroy").method).toBe(HttpMethod.DELETE);
        });
    });

    describe("group name prefixes are prepended to child route names", () => {
        test("a route named 'index' inside a name:'admin' group is addressable as 'admin.index'", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup.get("/", noopHandler).name("index");
            });
            router.compile(createTestServiceContainer());

            // The route's own name ("index") and the group prefix ("admin") are
            // joined with a single dot — the route is NOT addressable by its bare
            // own name, only by the resolved full name.
            expect(router.namedRouteRegistry().has("admin.index")).toBe(true);
            expect(router.namedRouteRegistry().has("index")).toBe(false);
            expect(router.namedRouteRegistry().requireByName("admin.index").name).toBe("admin.index");
        });

        test("the prefixed entry carries the joined group prefix path, not just the route's own segment", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup.get("/reports/:year", noopHandler).name("reports.show");
            });
            router.compile(createTestServiceContainer());

            const entry = router.namedRouteRegistry().requireByName("admin.reports.show");

            expect(entry.name).toBe("admin.reports.show");
            expect(entry.path).toBe("/admin/reports/:year");
        });
    });

    describe("nested groups accumulate name prefixes down the tree", () => {
        test("a route named 'index' under name:'users' under name:'admin' is addressable as 'admin.users.index'", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup.group({ prefix: "/users", name: "users" }, (usersGroup) => {
                    usersGroup.get("/", noopHandler).name("index");
                });
            });
            router.compile(createTestServiceContainer());

            const registry = router.namedRouteRegistry();

            expect(registry.has("admin.users.index")).toBe(true);
            // Neither an intermediate accumulation nor the bare own name is a
            // valid lookup key — only the fully accumulated prefix chain.
            expect(registry.has("users.index")).toBe(false);
            expect(registry.has("admin.index")).toBe(false);
            expect(registry.has("index")).toBe(false);
            expect(registry.requireByName("admin.users.index").path).toBe("/admin/users");
        });

        test("an unnamed intermediate group still contributes its prefix-skip: name:'admin' → unnamed group → name route yields 'admin.list'", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                // This inner group has a path prefix but no name — it must not
                // inject an empty dot segment into the accumulated name.
                adminGroup.group("/v1", (versionGroup) => {
                    versionGroup.get("/items", noopHandler).name("list");
                });
            });
            router.compile(createTestServiceContainer());

            const registry = router.namedRouteRegistry();

            expect(registry.has("admin.list")).toBe(true);
            // Regression guard: a nameless intermediate group must not produce a
            // double dot ("admin..list") or a trailing-dot artefact.
            expect(registry.has("admin..list")).toBe(false);
            expect(registry.requireByName("admin.list").path).toBe("/admin/v1/items");
        });
    });

    describe(".name() is order-independent with the other builder methods", () => {
        test(".middleware(...).name('x') and .name('x').middleware(...) register the identical full name", () => {
            // A class middleware reference compiles cleanly in either order, so
            // both routers can be fully compiled — the real proof that `.name()`
            // and `.middleware()` are order-independent is that both resolve the
            // same addressable name after compile.
            const middlewareThenName = new Router();
            middlewareThenName
                .get("/a", noopHandler)
                .middleware(OrderingProbeMiddleware)
                .name("ordering.a");
            middlewareThenName.compile(createTestServiceContainer());

            const nameThenMiddleware = new Router();
            nameThenMiddleware
                .get("/a", noopHandler)
                .name("ordering.a")
                .middleware(OrderingProbeMiddleware);
            nameThenMiddleware.compile(createTestServiceContainer());

            // Both orderings resolve to exactly the same addressable name.
            expect(middlewareThenName.namedRouteRegistry().requireByName("ordering.a").name)
                .toBe("ordering.a");
            expect(nameThenMiddleware.namedRouteRegistry().requireByName("ordering.a").name)
                .toBe("ordering.a");
        });

        test(".produces(...).name('x') and .name('x').produces(...) both register the same name regardless of which comes first", () => {
            const producesFirst = new Router();
            producesFirst
                .get("/feed", noopHandler)
                .produces("application/json")
                .name("feed.index");
            producesFirst.compile(createTestServiceContainer());

            const nameFirst = new Router();
            nameFirst
                .get("/feed", noopHandler)
                .name("feed.index")
                .produces("application/json");
            nameFirst.compile(createTestServiceContainer());

            expect(producesFirst.namedRouteRegistry().requireByName("feed.index").name).toBe("feed.index");
            expect(nameFirst.namedRouteRegistry().requireByName("feed.index").name).toBe("feed.index");
        });

        test("the same builder methods interleaved around .name() inside a group still resolve the prefixed name", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup
                    .get("/audit", noopHandler)
                    .produces("application/json")
                    .name("audit.index")
                    .produces("text/csv");
            });
            router.compile(createTestServiceContainer());

            expect(router.namedRouteRegistry().requireByName("admin.audit.index").name).toBe("admin.audit.index");
        });
    });

    describe("mutation-after-compile guard for .name()", () => {
        test("calling .name() after router.compile() throws — the route definitions are frozen at compile", () => {
            const router = new Router();

            const builder = router.get("/late", noopHandler);
            router.compile(createTestServiceContainer());

            // The builder is still in scope, but compile() has frozen the route
            // definitions; .name() must run the mutation guard and reject the
            // late write rather than silently mutating frozen metadata.
            expect(() => builder.name("late.binding")).toThrow("Cannot modify routes after the router has been compiled.");
        });

        test("a name applied late never leaks into the registry — the failed mutation leaves the route unnamed", () => {
            const router = new Router();

            const builder = router.get("/late", noopHandler);
            router.compile(createTestServiceContainer());

            try
            {
                builder.name("late.binding");
            }
            catch
            {
                // Swallowed deliberately: the point of this case is the registry
                // state AFTER the rejected mutation, not the throw itself (which
                // the previous case pins).
            }

            // The post-compile name must not have landed — requireByName must
            // fail with the unknown-name error, not return a sneaked-in entry.
            expect(router.namedRouteRegistry().has("late.binding")).toBe(false);
            expect(() => router.namedRouteRegistry().requireByName("late.binding")).toThrow(UnknownRouteNameError);
        });
    });

    describe("an unnamed route in a named group is not addressable", () => {
        test("a route with no .name() inside a name:'admin' group never enters the named registry", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                // No .name() — the group prefix alone must not make this route
                // addressable. A group name is a prefix, not a name.
                adminGroup.get("/dashboard", noopHandler);
            });
            router.compile(createTestServiceContainer());

            const registry = router.namedRouteRegistry();

            // Neither the bare prefix nor any prefix-derived guess resolves.
            expect(registry.has("admin")).toBe(false);
            expect(registry.has("admin.dashboard")).toBe(false);
        });

        test("requireByName for an unnamed-group route fails with UnknownRouteNameError naming the queried key", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup.get("/dashboard", noopHandler);
            });
            router.compile(createTestServiceContainer());

            // Pin the failure path: the lookup must fail because the name was
            // never registered (UnknownRouteNameError), carrying the exact key
            // that was asked for — not some other branch returning a stale hit.
            try
            {
                router.namedRouteRegistry().requireByName("admin");
                throw new Error("Expected requireByName('admin') to throw UnknownRouteNameError.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(UnknownRouteNameError);
                expect((error as UnknownRouteNameError).routeName).toBe("admin");
                expect((error as UnknownRouteNameError).message).toContain("'admin'");
            }
        });

        test("a named sibling is addressable even when an unnamed route shares the same named group", () => {
            const router = new Router();

            router.group({ prefix: "/admin", name: "admin" }, (adminGroup) => {
                adminGroup.get("/dashboard", noopHandler);          // unnamed
                adminGroup.get("/settings", noopHandler).name("settings"); // named
            });
            router.compile(createTestServiceContainer());

            const registry = router.namedRouteRegistry();

            // The unnamed route is absent, the named sibling resolves with its
            // group-prefixed full name — proving "unnamed" is per-route, not a
            // whole-group disqualification.
            expect(registry.has("admin.dashboard")).toBe(false);
            expect(registry.requireByName("admin.settings").path).toBe("/admin/settings");
        });
    });

    describe("route-name charset + structure are validated at registration", () => {
        test("a valid name (hyphens, underscores, digits, mixed case) round-trips through the builder → registry verbatim", () => {
            const router = new Router();

            // The full [A-Za-z0-9_-] charset across several dotted segments — the
            // registry keys by the raw string, so the lookup must match exactly.
            const name = "api-v2.Users_42.show-all";
            router.get("/api/users", noopHandler).name(name);
            router.compile(createTestServiceContainer());

            expect(router.namedRouteRegistry().requireByName(name).name).toBe(name);
        });

        test("a name with a space is rejected at registration — names are a clean charset, not free text", () => {
            let caught: unknown;

            try
            {
                new Router().get("/x", noopHandler).name("user dashboard");
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteNameError);
            expect((caught as InvalidRouteNameError).routeName).toBe("user dashboard");
        });

        test("a name with an emoji segment (surrogate pair) is rejected at registration — outside [A-Za-z0-9_-]", () => {
            // "🙂".length === 2; the builder's .name() validates the charset, so a
            // name carrying it throws when the route is declared, never registers.
            expect("🙂".length).toBe(2);

            expect(() => new Router().get("/reports/export", noopHandler).name("reports.🙂.export"))
                .toThrow(InvalidRouteNameError);
        });

        test("a name containing a control byte (DEL) is rejected at registration (written as the \\x7F escape)", () => {
            // U+007F DEL written as an escape so the source stays plain text.
            const nameWithDel = "audit.a\x7Fb";
            expect(nameWithDel.charCodeAt(7)).toBe(0x7F);

            expect(() => new Router().get("/audit", noopHandler).name(nameWithDel))
                .toThrow(InvalidRouteNameError);
        });

        test("a group name with a disallowed character (space) is rejected at registration", () => {
            expect(() => new Router().group({ name: "admin panel" }, (group) => {
                group.get("/dashboard", noopHandler).name("dashboard");
            })).toThrow(InvalidRouteNameError);
        });

        test("an empty-string name is rejected at registration with InvalidRouteNameError", () => {
            // An empty name has no addressable segment. The builder's .name()
            // validates eagerly, so this throws when the route is declared rather
            // than silently registering an unreachable "" key. Pinned to the
            // specific error so this is the name-validation path, not another throw.
            expect(() => new Router().get("/blank", noopHandler).name(""))
                .toThrow(InvalidRouteNameError);
        });

        test("a name with consecutive dots (an empty interior segment) is rejected at registration", () => {
            let caught: unknown;

            try
            {
                new Router().get("/x", noopHandler).name("admin..show");
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteNameError);
            expect((caught as InvalidRouteNameError).routeName).toBe("admin..show");
            expect((caught as InvalidRouteNameError).code).toBe("invalid-route-name");
        });

        test("a leading or trailing dot in a route name is rejected at registration", () => {
            expect(() => new Router().get("/a", noopHandler).name(".show"))
                .toThrow(InvalidRouteNameError);
            expect(() => new Router().get("/b", noopHandler).name("admin."))
                .toThrow(InvalidRouteNameError);
        });

        test("a group name written with a trailing dot is rejected — the framework adds the separator", () => {
            // Writing `name: "admin."` is the common habit the guard catches: the
            // trailing dot would create an empty segment once merged.
            expect(() => new Router().group({ name: "admin." }, (group) => {
                group.get("/dashboard", noopHandler).name("dashboard");
            })).toThrow(InvalidRouteNameError);
        });

        test("a very long name round-trips intact through compile without truncation", () => {
            const router = new Router();

            const longName = "segment.".repeat(500) + "tail"; // ~4 KB key
            router.get("/long", noopHandler).name(longName);
            router.compile(createTestServiceContainer());

            expect(router.namedRouteRegistry().requireByName(longName).name).toBe(longName);
            expect(router.namedRouteRegistry().requireByName(longName).name.length).toBe(longName.length);
        });
    });
});
