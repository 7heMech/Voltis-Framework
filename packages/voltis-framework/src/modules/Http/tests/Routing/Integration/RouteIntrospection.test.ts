import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Uri } from "@voltis/modules/Http/Url/Uri";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

/**
 * Integration coverage for request-level route introspection: the state the
 * router writes onto `context.request` during `router.resolve(context)`, and the
 * three accessors a handler reads it back through:
 *
 *   - `request.route?.name`   — the resolved FULL name (group prefix + own name),
 *                               or `null` for an unnamed / unmatched route,
 *   - `request.routeIs(...)`  — glob matching of that resolved name,
 *   - `request.uri()`         — the current request URL as a fluent {@link Uri}.
 *
 * The driver is the real public surface: build a `Router` with NAMED routes
 * (some inside a name-prefixed group so the resolved name is the full,
 * accumulated name), `compile()`, then `Context.create(new Request(url))` and
 * `router.resolve(context)`. Assertions read `context.request` — exactly what a
 * handler sees mid-request.
 *
 * Deliberately OUT of scope (owned by dedicated suites):
 *   - the `RouteNamePattern` glob matrix — here we only assert that `routeIs`
 *     delegates correctly (a matching pattern is true, a non-matching one false),
 *     not the full wildcard semantics,
 *   - the `Uri` class internals — here we assert `uri()` returns a `Uri` whose
 *     `toString()` is the request's full URL, not the fluent `with*` surface,
 *   - the `NamedRouteRegistry` lookup half (covered by RouteNaming / NamedRouteRegistry).
 */

// A handler that satisfies the RouteHandler signature. These tests drive
// `router.resolve(context)`, which sets the matched-route metadata as a side
// effect and never invokes the handler, so the body is irrelevant.
const noopHandler = ((): any => undefined) as RouteHandler;

// Build the canonical router used across most cases: a name-prefixed group of
// user routes, a root-level named route, and a deliberately UNNAMED route. A
// fresh router per call keeps each test isolated from compile-time freezing.
function createCompiledRouter(): Router
{
    const router = new Router();

    router.group({ prefix: "/users", name: "users" }, (usersGroup) => {
        usersGroup.get("/", noopHandler).name("index");
        usersGroup.get("/:id", noopHandler).name("show");
    });

    router.get("/login", noopHandler).name("login");

    // No `.name(...)` — this route stays unnamed even though it matches.
    router.get("/health", noopHandler);

    router.compile();

    return router;
}

function createRequestContext(path: string): Context
{
    return Context.create(new Request(`https://voltis.test${path}`));
}

describe("Request route introspection: resolve() → context.request", () => {
    describe("request.route?.name is the resolved FULL name after a named route matches", () => {
        test("a route named 'show' inside a name:'users' group resolves to the full name 'users.show'", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            const result = router.resolve(context);

            // The resolve must have matched — otherwise the name assertion below
            // would pass vacuously against a never-set `null`.
            expect(result.status).toBe("matched");
            // The accessor exposes the merged prefix + own name, not the bare
            // own name "show".
            expect(context.request.route?.name).toBe("users.show");
        });

        test("a root-level named route resolves to its exact name with no accidental prefix or dot artefact", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/login");

            const result = router.resolve(context);

            expect(result.status).toBe("matched");
            // A root route has no group namePrefix — the name must be precisely
            // "login", never ".login" / "login." from the merge helper.
            expect(context.request.route?.name).toBe("login");
        });

        test("the group-root route ('/' inside name:'users') resolves to the prefixed name 'users.index'", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users");

            const result = router.resolve(context);

            expect(result.status).toBe("matched");
            expect(context.request.route?.name).toBe("users.index");
        });

        test("the matched route's method and path travel onto context.request alongside the name", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            // The same metadata object backs routeIs / route.name; pin that the
            // whole record (not just the name) is populated for the matched route.
            expect(context.request.route?.method).toBe(HttpMethod.GET);
            expect(context.request.route?.path).toBe("/users/:id");
            expect(context.request.route?.params).toEqual({ id: "42" });
        });
    });

    describe("request.route?.name is null when the matched route is UNNAMED", () => {
        test("a route registered with no .name() resolves matched but carries a null name", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/health");

            const result = router.resolve(context);

            // Pin the failure path: the route DID match (so name=null is the
            // genuine "unnamed route" branch, not the "no route matched" branch).
            expect(result.status).toBe("matched");
            expect(context.request.route).not.toBeNull();
            expect(context.request.route?.name).toBeNull();
        });
    });

    describe("request.routeIs(pattern) delegates to RouteNamePattern over the resolved name", () => {
        test("a wildcard pattern matching the resolved name returns true", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            // "users.show" matches the glob "users.*".
            expect(context.request.routeIs("users.*")).toBe(true);
        });

        test("an exact-name pattern equal to the resolved name returns true", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            // A pattern with no `*` is an exact comparison against "users.show".
            expect(context.request.routeIs("users.show")).toBe(true);
        });

        test("a non-matching pattern over the same resolved name returns false", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            // The matched name is "users.show"; "posts.*" must not match it.
            // This pins that a `true` from the matching case above is genuinely
            // pattern-driven, not a function that always returns true.
            expect(context.request.routeIs("posts.*")).toBe(false);
        });

        test("routeIs returns true when ANY of several patterns matches and false when none do", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            // Variadic patterns are OR-combined: a single matching member wins.
            expect(context.request.routeIs("admin.*", "users.show", "auth.login")).toBe(true);
            // …and when every member misses, the whole call is false.
            expect(context.request.routeIs("admin.*", "billing.show", "auth.login")).toBe(false);
        });
    });

    describe("request.routeIs is false when there is no usable resolved name", () => {
        test("routeIs returns false for the matched UNNAMED route — even against a pattern that would match an empty name", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/health");

            const result = router.resolve(context);

            // Pin the branch: the route matched (status "matched") but is
            // unnamed, so routeIs short-circuits to false on the null name —
            // NOT because no route matched.
            expect(result.status).toBe("matched");
            // "*" would match any non-null name; an unnamed route must STILL be
            // false, proving the null-name guard fires before pattern matching.
            expect(context.request.routeIs("*")).toBe(false);
            expect(context.request.routeIs("health")).toBe(false);
        });

        test("routeIs returns false on a fresh request before any route has matched", () => {
            // No resolve() call: matchedRoute is still null. The accessor must
            // not throw and must report false for any pattern, including "*".
            const context = createRequestContext("/users/42");

            expect(context.request.route).toBeNull();
            expect(context.request.routeIs("*")).toBe(false);
            expect(context.request.routeIs("users.show")).toBe(false);
        });

        test("routeIs reverts to false after a prior match is cleared by a subsequent non-matching resolve", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);
            expect(context.request.routeIs("users.show")).toBe(true);

            // resolve() begins by clearing the previous match. A non-existent
            // path leaves no new match, so the prior name must not linger —
            // routeIs returns to false rather than reporting the stale name.
            const secondContext = Context.create(new Request("https://voltis.test/nope/nope"));
            const result = router.resolve(secondContext);

            expect(result.status).toBe("not-found");
            expect(secondContext.request.route).toBeNull();
            expect(secondContext.request.routeIs("users.show")).toBe(false);
        });
    });

    describe("request.routeIs over resolved names that survive verbatim through resolve()", () => {
        test("a wildcard pattern matches a resolved name containing an emoji (surrogate pair) segment", () => {
            const router = new Router();

            // "🙂".length === 2 — the name carries a surrogate pair. The router
            // must key and match the exact UTF-16 string, never a stripped form.
            expect("🙂".length).toBe(2);
            router.get("/reports/export", noopHandler).name("reports.🙂.export");
            router.compile();

            const context = createRequestContext("/reports/export");
            router.resolve(context);

            expect(context.request.route?.name).toBe("reports.🙂.export");
            // The `*` wildcard spans the surrogate pair, so a prefix glob matches.
            expect(context.request.routeIs("reports.*")).toBe(true);
            // A near-miss pattern that drops the emoji must NOT match, proving
            // the surrogate pair is part of the compared name.
            expect(context.request.routeIs("reports..export")).toBe(false);
        });

        test("an exact pattern matches a resolved name containing a control character (DEL), distinct from its stripped form", () => {
            const router = new Router();

            // U+007F DEL written as an escape so the source file stays plain text.
            const nameWithDel = "audit.a\x7Fb";
            expect(nameWithDel.charCodeAt(7)).toBe(0x7F);

            router.get("/audit", noopHandler).name(nameWithDel);
            router.compile();

            const context = createRequestContext("/audit");
            router.resolve(context);

            expect(context.request.route?.name).toBe(nameWithDel);
            expect(context.request.routeIs(nameWithDel)).toBe(true);
            // The stripped variant must miss — no silent sanitisation of the
            // matched name before comparison.
            expect(context.request.routeIs("audit.ab")).toBe(false);
        });

        test("an empty-string route name is matched as an addressable (if unusual) name, distinct from an unnamed route", () => {
            const router = new Router();

            // An empty string is NOT null: the route IS named (with ""), so its
            // resolved name is "" and routeIs("") matches it. This pins the
            // null-vs-empty-string distinction the null-name guard turns on.
            router.get("/blank", noopHandler).name("");
            router.compile();

            const context = createRequestContext("/blank");
            const result = router.resolve(context);

            expect(result.status).toBe("matched");
            expect(context.request.route?.name).toBe("");
            // routeIs("") matches the empty resolved name; "*" also matches a
            // non-null (empty) name. Both must be true here — contrast the
            // unnamed-route case above, where the same patterns are false.
            expect(context.request.routeIs("")).toBe(true);
            expect(context.request.routeIs("*")).toBe(true);
        });
    });

    describe("request.uri() returns a Uri whose toString() is the request's full URL", () => {
        test("for a plain matched request, uri().toString() equals request.url.full()", () => {
            const router = createCompiledRouter();
            const context = createRequestContext("/users/42");

            router.resolve(context);

            const uri = context.request.uri();

            // The contract: uri() is Uri.of(request.url.full()). Pin both that
            // a Uri instance comes back and that it serialises to the same
            // full effective URL the request reports.
            expect(uri).toBeInstanceOf(Uri);
            expect(uri.toString()).toBe(context.request.url.full());
            // On a direct (non-proxied) https request to a default-port host,
            // full() is the absolute origin + path, with no port suffix.
            expect(uri.toString()).toBe("https://voltis.test/users/42");
        });

        test("uri() is available before any route matches — it derives from the URL, not the matched route", () => {
            // No resolve() — uri() must not depend on route introspection state.
            const context = createRequestContext("/login");

            const uri = context.request.uri();

            expect(uri).toBeInstanceOf(Uri);
            expect(uri.toString()).toBe("https://voltis.test/login");
        });

        test("uri().toString() preserves the query string of the requested URL", () => {
            const context = Context.create(new Request("https://voltis.test/search?q=voltis&page=2"));

            const uri = context.request.uri();

            // The query is part of full(); Uri round-trips it through URL intact.
            expect(uri.toString()).toBe(context.request.url.full());
            expect(uri.toString()).toBe("https://voltis.test/search?q=voltis&page=2");
        });

        test("uri().toString() reflects an explicit non-default port in the requested URL", () => {
            const context = Context.create(new Request("https://voltis.test:8443/users/42"));

            const uri = context.request.uri();

            // A non-default port is retained in the httpHost, so full() — and
            // therefore the Uri — carry the `:8443` suffix.
            expect(uri.toString()).toBe(context.request.url.full());
            expect(uri.toString()).toBe("https://voltis.test:8443/users/42");
        });

        test("uri().toString() carries percent-encoded path bytes exactly as received (UTF-8 é)", () => {
            // "/users/%C3%A9" is the UTF-8 encoding of 'é'. full() emits the raw
            // pathname as received; Uri.of → new URL re-serialises it without
            // decoding, so the percent-encoding survives byte-for-byte.
            const context = Context.create(new Request("https://voltis.test/users/%C3%A9"));

            const uri = context.request.uri();

            expect(uri.toString()).toBe(context.request.url.full());
            expect(uri.toString()).toBe("https://voltis.test/users/%C3%A9");
        });

        test("a fresh uri() call returns a new Uri whose value still matches full() — derivation is repeatable", () => {
            const context = createRequestContext("/users/42");

            const firstUri = context.request.uri();
            const secondUri = context.request.uri();

            // uri() builds a fresh Uri each call (no shared mutable state); both
            // must serialise to the same canonical value.
            expect(firstUri.toString()).toBe(secondUri.toString());
            expect(secondUri.toString()).toBe(context.request.url.full());
        });
    });
});
