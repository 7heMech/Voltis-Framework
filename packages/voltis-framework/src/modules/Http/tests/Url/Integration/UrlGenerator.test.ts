import { describe, expect, test } from "bun:test";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { Uri } from "#voltis/modules/Http/Url/Uri";
import { InvalidApplicationUrlError } from "#voltis/modules/Http/Url/InvalidApplicationUrlError";
import { RouteUrlMaterialiser } from "#voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlSigner } from "#voltis/modules/Http/Url/UrlSigner";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { bindController } from "#voltis/modules/Http/Controllers/ControllerBinder";
import { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { UnknownRouteActionError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteActionError";
import { AmbiguousRouteActionError } from "#voltis/modules/Http/Routing/Errors/AmbiguousRouteActionError";
import { RouteUrlGenerationError } from "#voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";
import { MissingRouteParameterError } from "#voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Integration tests for {@link UrlGenerator}'s NON-SIGNING surface — `to`,
 * `route`, `action`, and their `Uri`-returning companions (`toUri`, `routeUri`,
 * `actionUri`) — wired against REAL collaborators.
 *
 * The generator is built exactly as the framework module builds it at boot: a
 * compiled {@link Router} supplies the live {@link NamedRouteRegistry} and
 * {@link ControllerActionRouteIndex}, a real {@link RouteUrlMaterialiser} does
 * the path/query substitution, and a real {@link UrlSigner} (backed by a real
 * encryption manager) is present even though these tests never sign — its mere
 * presence proves the non-signing paths never touch it. The only seam left as a
 * test double is the lazy `app.url` resolver, because its laziness and
 * memoisation are themselves under test.
 *
 * Signing (`signedRoute` / `temporarySignedRoute` / `hasValidSignature` /
 * `signedRouteUri`), the {@link Uri} class internals, and the {@link Redirector}
 * are owned by their own suites and are deliberately out of scope here.
 *
 * The application base URL is `https://app.test` throughout, so an absolute,
 * same-origin URL is expected to read `https://app.test<path-and-query>`.
 */

const APPLICATION_BASE_URL = "https://app.test";

/**
 * A tiny real controller so `bindController` yields genuine
 * `ControllerActionReference` objects for the `action(...)` tests. Reverse
 * routing only reads the bound `(controllerClass, methodName)` identity — the
 * method bodies are inert and never executed during URL generation.
 */
class UrlGeneratorTestControllerDefinition extends Controller
{
    public async show(): Promise<HttpResponse>
    {
        return new HttpResponse();
    }

    public async list(): Promise<HttpResponse>
    {
        return new HttpResponse();
    }

    public async update(): Promise<HttpResponse>
    {
        return new HttpResponse();
    }
}

const UrlGeneratorTestController = bindController(UrlGeneratorTestControllerDefinition);

/**
 * Build a compiled router carrying the named and controller-action routes the
 * generator tests need. Plain handlers are inert; reverse routing only reads
 * route metadata (name, path, parsed segments) and the bound action identity.
 *
 * Controller-action routes:
 *  - GET  /controller/users/:id      → show   (single binding, unambiguous)
 *  - GET  /controller/users          → list   (single binding, also given a name)
 *  - PUT  /controller/users/:id      → update (FIRST of two bindings)
 *  - POST /controller/users/:id/sync → update (SECOND of two — makes update ambiguous)
 */
function buildCompiledRouter(): Router
{
    const router = new Router();
    const inertHandler = (): HttpResponse => new HttpResponse();

    router.get("/dashboard", inertHandler).name("dashboard");
    router.get("/users/:id", inertHandler).name("users.show");
    router.get("/files/:id?", inertHandler).name("files.show");

    // A root-level greedy catch-all: its `**` capture is the FIRST path segment,
    // so a supplied value beginning with "/" would materialise to "//evil.com"
    // (a protocol-relative URL) without the same-origin coercion. Used to prove
    // the greedy-capture open-redirect vector is closed.
    router.get("/**", inertHandler).name("catch.all");

    // Single-binding controller actions (action() resolves these unambiguously).
    router.get("/controller/users/:id", UrlGeneratorTestController.show).name("controller.users.show");
    router.get("/controller/users", UrlGeneratorTestController.list).name("controller.users.list");

    // Two routes bound to the SAME action (update) — makes action(update) ambiguous.
    router.put("/controller/users/:id", UrlGeneratorTestController.update);
    router.post("/controller/users/:id/sync", UrlGeneratorTestController.update);

    return router.compile(createTestServiceContainer());
}

/**
 * Construct a generator against a freshly compiled router, with a caller-chosen
 * `app.url` resolver so the laziness/memoisation tests can supply a throwing or
 * counting resolver. Defaults to a constant returning {@link APPLICATION_BASE_URL}.
 */
function buildUrlGenerator(applicationUrlResolver: () => string = () => APPLICATION_BASE_URL): UrlGenerator
{
    const router = buildCompiledRouter();

    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        applicationUrlResolver
    );
}

describe("UrlGenerator (non-signing generation)", () => {

    describe("to(path, query?) — arbitrary-path generation", () => {

        test("produces an absolute, same-origin URL by default", () => {
            const urls = buildUrlGenerator();

            expect(urls.to("/docs")).toBe("https://app.test/docs");
        });

        test("adds a leading slash to a slash-less path before prefixing the base URL", () => {
            // SameOriginPath.coerce gives a bare path its leading slash, so it
            // still produces a well-formed absolute URL rather than gluing onto
            // the host with no separator.
            const urls = buildUrlGenerator();

            expect(urls.to("docs")).toBe("https://app.test/docs");
        });

        test("returns a relative path (no base URL) when { absolute: false } is requested", () => {
            const urls = buildUrlGenerator();

            expect(urls.to("/docs", undefined, { absolute: false })).toBe("/docs");
        });

        test("a relative slash-less path is still normalised to have its leading slash", () => {
            const urls = buildUrlGenerator();

            expect(urls.to("docs", undefined, { absolute: false })).toBe("/docs");
        });

        test("appends a query map as a sorted query string on an otherwise query-less path", () => {
            // URLSearchParams.sort() orders keys; the example mirrors the JSDoc
            // contract `to("/docs", { page: 2 })` → ".../docs?page=2".
            const urls = buildUrlGenerator();

            expect(urls.to("/docs", { page: 2 })).toBe("https://app.test/docs?page=2");
        });

        test("merges the query map OVER a query already present inline on the path — a passed key replaces the inline value", () => {
            // The path already carries ?page=1&sort=asc; the map overrides page and
            // adds limit. Result is sorted: limit, page, sort.
            const urls = buildUrlGenerator();

            expect(urls.to("/docs?page=1&sort=asc", { page: 9, limit: 50 })).toBe(
                "https://app.test/docs?limit=50&page=9&sort=asc"
            );
        });

        test("keeps an inline query untouched when no query map is supplied", () => {
            // With query === undefined the path-and-query is passed through verbatim,
            // never re-parsed or re-sorted.
            const urls = buildUrlGenerator();

            expect(urls.to("/search?z=1&a=2")).toBe("https://app.test/search?z=1&a=2");
        });

        test("an empty query map collapses to a bare path with no trailing '?'", () => {
            // Object.keys({}) is empty, so the merged URLSearchParams stringifies to
            // "" and the '?' is dropped — never a dangling "/docs?".
            const urls = buildUrlGenerator();

            expect(urls.to("/docs", {})).toBe("https://app.test/docs");
        });

        test("strips a trailing slash on the base URL so the joined URL never doubles the slash", () => {
            // normaliseApplicationUrl removes one trailing slash from app.url; the
            // path supplies its own leading slash, so "https://app.test/" + "/docs"
            // must not become "https://app.test//docs".
            const urls = buildUrlGenerator(() => "https://app.test/");

            expect(urls.to("/docs")).toBe("https://app.test/docs");
        });

        describe("type-domain edge cases on to()", () => {

            test("percent-encodes a space in a query VALUE as '+' (URLSearchParams semantics on the to() path)", () => {
                // to() builds its query through URLSearchParams, whose toString
                // renders a space as '+'. This documents the to()-path encoding,
                // which differs from the materialiser's %20 used by route().
                const urls = buildUrlGenerator();

                expect(urls.to("/search", { term: "voltis framework" })).toBe(
                    "https://app.test/search?term=voltis+framework"
                );
            });

            test("encodes an emoji (surrogate pair) query value without emitting the raw code units", () => {
                // "🙂".length === 2 (surrogate pair). The value must be escaped into
                // the query, never written raw onto the wire.
                const smile = "🙂"; // U+1F642 SLIGHTLY SMILING FACE
                expect(smile.length).toBe(2);

                const urls = buildUrlGenerator();
                const generated = urls.to("/react", { mood: smile });

                expect(generated).toBe(`https://app.test/react?mood=${encodeURIComponent(smile)}`);
                expect(generated).not.toContain(smile);
            });

            test("carries a NUL control character in a query value as its escape, never as a raw byte", () => {
                // U+0000 written as \x00 keeps the file plain-text; the charCodeAt
                // pins the intended byte. URLSearchParams escapes it as %00.
                const valueWithNul = "a\x00b";
                expect(valueWithNul.charCodeAt(1)).toBe(0);

                const urls = buildUrlGenerator();

                expect(urls.to("/audit", { trace: valueWithNul })).toBe(
                    "https://app.test/audit?trace=a%00b"
                );
            });

            test("handles a very long path without truncating the generated URL", () => {
                const longSegment = "x".repeat(8192);
                const urls = buildUrlGenerator();

                const generated = urls.to(`/${longSegment}`);

                expect(generated).toBe(`https://app.test/${longSegment}`);
                expect(generated.length).toBe("https://app.test/".length + 8192);
            });

            test("preserves the order of distinct query keys deterministically (sorted) regardless of insertion order", () => {
                // The merge sorts keys, so the same set yields the same string no
                // matter the property declaration order.
                const urls = buildUrlGenerator();

                expect(urls.to("/items", { c: 3, a: 1, b: 2 })).toBe(
                    "https://app.test/items?a=1&b=2&c=3"
                );
            });
        });
    });

    describe("route(name, parameters, options?) — named-route generation", () => {

        test("resolves a parameterless named route to its absolute URL", () => {
            const urls = buildUrlGenerator();

            expect(urls.route("dashboard")).toBe("https://app.test/dashboard");
        });

        test("substitutes a path parameter into the named route's URL", () => {
            // users.show is "/users/:id" — the id is interpolated into the path.
            const urls = buildUrlGenerator();

            expect(urls.route("users.show", { id: 42 })).toBe("https://app.test/users/42");
        });

        test("substitutes path params and appends leftover (non-path) params as a sorted query string", () => {
            // `id` is consumed by the path; `tab` and `ref` have no matching
            // segment, so they are appended via the materialiser's %20-style query
            // serialiser, sorted by key.
            const urls = buildUrlGenerator();

            expect(urls.route("users.show", { id: 7, tab: "billing", ref: "email" })).toBe(
                "https://app.test/users/7?ref=email&tab=billing"
            );
        });

        test("returns a RELATIVE path-and-query (no base URL) under { absolute: false }", () => {
            // The contract for { absolute: false } is path + query only — the
            // app.url base is omitted entirely.
            const urls = buildUrlGenerator();

            expect(urls.route("users.show", { id: 7, tab: "billing" }, { absolute: false })).toBe(
                "/users/7?tab=billing"
            );
        });

        test("drops a trailing optional parameter that has no value", () => {
            // files.show is "/files/:id?" — with no id the optional segment is
            // dropped, leaving the bare static prefix.
            const urls = buildUrlGenerator();

            expect(urls.route("files.show")).toBe("https://app.test/files");
        });

        test("substitutes a trailing optional parameter when a value IS supplied", () => {
            const urls = buildUrlGenerator();

            expect(urls.route("files.show", { id: 99 })).toBe("https://app.test/files/99");
        });

        describe("when the route name is not registered", () => {

            test("throws UnknownRouteNameError naming the missing route — the unknown-name path, not a parameter error", () => {
                // Pin the SPECIFIC rejection: an unregistered name surfaces
                // UnknownRouteNameError from requireByName, never a
                // MissingRouteParameterError or a silent empty URL.
                const urls = buildUrlGenerator();
                const generateMissing = () => urls.route("nope.missing");

                expect(generateMissing).toThrow(UnknownRouteNameError);
                expect(generateMissing).toThrow("nope.missing");

                let thrown: unknown;
                try
                {
                    generateMissing();
                }
                catch (error)
                {
                    thrown = error;
                }

                expect(thrown).toBeInstanceOf(UnknownRouteNameError);
                expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
                expect(thrown).not.toBeInstanceOf(MissingRouteParameterError);
                if (thrown instanceof UnknownRouteNameError)
                {
                    expect(thrown.routeName).toBe("nope.missing");
                    expect(thrown.code).toBe("unknown-route-name");
                    expect(thrown.message).toContain("No route is registered with the name");
                }
            });

            test("throws UnknownRouteNameError for the empty string name", () => {
                // The empty string is never a registered key (only routes given an
                // own .name() register), so it must hit the unknown-name path.
                const urls = buildUrlGenerator();
                const generateEmpty = () => urls.route("");

                expect(generateEmpty).toThrow(UnknownRouteNameError);

                let thrown: unknown;
                try
                {
                    generateEmpty();
                }
                catch (error)
                {
                    thrown = error;
                }

                expect(thrown).toBeInstanceOf(UnknownRouteNameError);
                if (thrown instanceof UnknownRouteNameError)
                {
                    expect(thrown.routeName).toBe("");
                }
            });
        });

        describe("type-domain edge cases on route()", () => {

            test("percent-encodes an emoji path parameter (surrogate pair) into the URL", () => {
                // "🙂".length === 2. The materialiser encodes the value into a valid
                // path segment; the raw surrogate pair must never reach the wire.
                const smile = "🙂"; // U+1F642 SLIGHTLY SMILING FACE
                expect(smile.length).toBe(2);

                const urls = buildUrlGenerator();
                const generated = urls.route("users.show", { id: smile });

                expect(generated).toBe(`https://app.test/users/${encodeURIComponent(smile)}`);
                expect(generated).not.toContain(smile);
            });

            test("percent-encodes reserved URL characters in a path parameter so they cannot forge extra path/query structure", () => {
                // A value carrying "/", "?", "#", "&" and a space must be escaped, or
                // it could inject structure into the generated URL.
                const hostileValue = "a/b?c#d&e f";

                const urls = buildUrlGenerator();
                const generated = urls.route("users.show", { id: hostileValue });

                expect(generated).toBe(`https://app.test/users/${encodeURIComponent(hostileValue)}`);
                expect(generated).not.toContain("?c");
                expect(generated).not.toContain("#d");
            });

            test("coerces a numeric zero path parameter to '0' rather than dropping it as falsy", () => {
                // Regression: a falsy-but-present value (0) must still substitute —
                // it is a legitimate id, not an absent optional.
                const urls = buildUrlGenerator();

                expect(urls.route("users.show", { id: 0 })).toBe("https://app.test/users/0");
            });

            test("coerces a boolean false path parameter to 'false' rather than dropping it", () => {
                const urls = buildUrlGenerator();

                expect(urls.route("users.show", { id: false })).toBe("https://app.test/users/false");
            });
        });
    });

    describe("action(actionRef, parameters, options?) — controller-action generation", () => {

        test("resolves the single route bound to a controller action and substitutes its path parameter", () => {
            // controller.users.show is GET /controller/users/:id bound to
            // UrlGeneratorTestController.show — exactly one route, so it resolves.
            const urls = buildUrlGenerator();

            expect(urls.action(UrlGeneratorTestController.show, { id: 5 })).toBe(
                "https://app.test/controller/users/5"
            );
        });

        test("resolves a parameterless controller-action route", () => {
            const urls = buildUrlGenerator();

            expect(urls.action(UrlGeneratorTestController.list)).toBe("https://app.test/controller/users");
        });

        test("returns a relative path-and-query for a controller action under { absolute: false }", () => {
            const urls = buildUrlGenerator();

            expect(urls.action(UrlGeneratorTestController.show, { id: 5, tab: "edit" }, { absolute: false })).toBe(
                "/controller/users/5?tab=edit"
            );
        });

        describe("when no route is bound to the action", () => {

            test("throws UnknownRouteActionError naming the controller and method — the unbound-action path", () => {
                // UrlGeneratorTestController.update IS bound (to two routes), so we
                // need an action that is bound to NO route. A fresh, unrouted
                // controller's action is never indexed.
                class UnroutedControllerDefinition extends Controller
                {
                    public async orphan(): Promise<HttpResponse>
                    {
                        return new HttpResponse();
                    }
                }

                const UnroutedController = bindController(UnroutedControllerDefinition);
                const urls = buildUrlGenerator();
                const generateUnbound = () => urls.action(UnroutedController.orphan);

                expect(generateUnbound).toThrow(UnknownRouteActionError);
                expect(generateUnbound).toThrow("orphan");

                let thrown: unknown;
                try
                {
                    generateUnbound();
                }
                catch (error)
                {
                    thrown = error;
                }

                expect(thrown).toBeInstanceOf(UnknownRouteActionError);
                expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
                expect(thrown).not.toBeInstanceOf(AmbiguousRouteActionError);
                if (thrown instanceof UnknownRouteActionError)
                {
                    expect(thrown.methodName).toBe("orphan");
                    expect(thrown.code).toBe("unknown-route-action");
                    expect(thrown.message).toContain("No route is registered for the controller action");
                }
            });
        });

        describe("when the same action is bound to more than one route", () => {

            test("throws AmbiguousRouteActionError carrying the route count — the ambiguity path, not the unbound-action path", () => {
                // UrlGeneratorTestController.update is bound to TWO routes
                // (PUT /controller/users/:id and POST /controller/users/:id/sync),
                // so action() cannot pick one. Pin that it is the ambiguity branch
                // (count > 1), distinct from the unbound branch (count === 0).
                const urls = buildUrlGenerator();
                const generateAmbiguous = () => urls.action(UrlGeneratorTestController.update, { id: 1 });

                expect(generateAmbiguous).toThrow(AmbiguousRouteActionError);

                let thrown: unknown;
                try
                {
                    generateAmbiguous();
                }
                catch (error)
                {
                    thrown = error;
                }

                expect(thrown).toBeInstanceOf(AmbiguousRouteActionError);
                expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
                expect(thrown).not.toBeInstanceOf(UnknownRouteActionError);
                if (thrown instanceof AmbiguousRouteActionError)
                {
                    expect(thrown.methodName).toBe("update");
                    expect(thrown.routeCount).toBe(2);
                    expect(thrown.code).toBe("ambiguous-route-action");
                    expect(thrown.message).toContain("is registered on 2 routes");
                }
            });
        });
    });

    describe("same-origin guarantee — open-redirect prevention", () => {

        // How a browser resolves a Location/href value: the second argument is the
        // application's own origin. A returned host of "evil.com" means the value
        // escaped our origin; "app.test" means it stayed put.
        function resolvedHost(generated: string): string
        {
            return new URL(generated, APPLICATION_BASE_URL).host;
        }

        test("CANARY: a raw protocol-relative // value genuinely escapes the origin — the threat this guards against", () => {
            // Documents WHY coercion exists: used verbatim in a Location header,
            // "//evil.com" resolves to evil.com, an open redirect. The generator
            // must never emit this shape.
            expect(resolvedHost("//evil.com")).toBe("evil.com");
        });

        describe("to() coerces a hostile path to the application origin", () => {

            test("protocol-relative //evil.com under { absolute: false } collapses to same-origin /evil.com", () => {
                // The headline review case: relative output must not be a
                // protocol-relative URL a browser would send off-site.
                const urls = buildUrlGenerator();
                const generated = urls.to("//evil.com", undefined, { absolute: false });

                expect(generated).toBe("/evil.com");
                expect(resolvedHost(generated)).toBe("app.test");
            });

            test("protocol-relative //evil.com under absolute (default) stays on the configured host", () => {
                const urls = buildUrlGenerator();
                const generated = urls.to("//evil.com");

                expect(generated).toBe("https://app.test/evil.com");
                expect(new URL(generated).host).toBe("app.test");
            });

            test("backslash variant /\\evil.com collapses to /evil.com under { absolute: false }", () => {
                const urls = buildUrlGenerator();
                const generated = urls.to("/\\evil.com", undefined, { absolute: false });

                expect(generated).toBe("/evil.com");
                expect(resolvedHost(generated)).toBe("app.test");
            });

            test("a TAB spliced between leading slashes is stripped and collapsed (browsers strip TAB before parsing)", () => {
                const hostilePath = "/\t/evil.com";
                expect(hostilePath.charCodeAt(1)).toBe(9); // U+0009 TAB

                const urls = buildUrlGenerator();
                const generated = urls.to(hostilePath, undefined, { absolute: false });

                expect(generated).toBe("/evil.com");
                expect(resolvedHost(generated)).toBe("app.test");
            });

            test("a leading-collapsed path keeps its query string", () => {
                const urls = buildUrlGenerator();

                expect(urls.to("//evil.com?ref=1", undefined, { absolute: false })).toBe("/evil.com?ref=1");
            });

            test("a legitimate INTERNAL double slash is left untouched — only the leading run is fixed", () => {
                const urls = buildUrlGenerator();

                expect(urls.to("/foo//bar", undefined, { absolute: false })).toBe("/foo//bar");
            });
        });

        describe("route() coerces a greedy ** capture whose value begins with '/'", () => {

            test("a root-level catch-all greedy value '/evil.com' cannot materialise into protocol-relative //evil.com (relative)", () => {
                // catch.all is "/**": the greedy capture is the FIRST segment, so a
                // value beginning with "/" would join to "//evil.com" without the
                // guard. This is the route()-side open-redirect vector.
                const urls = buildUrlGenerator();
                const generated = urls.route("catch.all", { greedyWildcard: "/evil.com" }, { absolute: false });

                expect(generated).toBe("/evil.com");
                expect(resolvedHost(generated)).toBe("app.test");
            });

            test("the same greedy value under absolute stays on the configured host", () => {
                const urls = buildUrlGenerator();
                const generated = urls.route("catch.all", { greedyWildcard: "/evil.com" });

                expect(generated).toBe("https://app.test/evil.com");
                expect(new URL(generated).host).toBe("app.test");
            });
        });
    });

    describe("toUri / routeUri / actionUri — Uri-returning companions", () => {

        test("toUri returns a Uri whose toString equals the to() string form", () => {
            const urls = buildUrlGenerator();

            const uri = urls.toUri("/docs", { page: 2 });

            expect(uri).toBeInstanceOf(Uri);
            expect(uri.toString()).toBe(urls.to("/docs", { page: 2 }));
            expect(uri.toString()).toBe("https://app.test/docs?page=2");
        });

        test("routeUri returns a Uri whose toString equals the route() string form", () => {
            const urls = buildUrlGenerator();

            const uri = urls.routeUri("users.show", { id: 42, tab: "billing" });

            expect(uri).toBeInstanceOf(Uri);
            expect(uri.toString()).toBe(urls.route("users.show", { id: 42, tab: "billing" }));
            expect(uri.toString()).toBe("https://app.test/users/42?tab=billing");
        });

        test("actionUri returns a Uri whose toString equals the action() string form", () => {
            const urls = buildUrlGenerator();

            const uri = urls.actionUri(UrlGeneratorTestController.show, { id: 5 });

            expect(uri).toBeInstanceOf(Uri);
            expect(uri.toString()).toBe(urls.action(UrlGeneratorTestController.show, { id: 5 }));
            expect(uri.toString()).toBe("https://app.test/controller/users/5");
        });

        test("routeUri propagates UnknownRouteNameError for an unregistered name before any Uri is built", () => {
            // Uri.of(new URL(...)) would itself throw on a bare relative path, so the
            // error a caller sees for a bad name must be the route-lookup error, not
            // a URL-parse error — proving the lookup fails first.
            const urls = buildUrlGenerator();

            expect(() => urls.routeUri("nope.missing")).toThrow(UnknownRouteNameError);
        });
    });

    describe("lazy app.url resolution and memoisation", () => {

        test("does NOT invoke the app.url resolver at construction time", () => {
            // The generator is built at boot to be threaded into per-request
            // Context; it must not force app.url to exist merely by being created.
            // A throwing resolver constructed but never triggered proves laziness.
            let resolverCallCount = 0;
            const throwingResolver = (): string => {
                resolverCallCount += 1;
                throw new Error("app.url resolver must not be called at construction");
            };

            const router = buildCompiledRouter();

            // Construction alone must not call the resolver.
            const urls = new UrlGenerator(
                router.namedRouteRegistry(),
                router.controllerActionRouteIndex(),
                new RouteUrlMaterialiser(),
                new UrlSigner(makeEncryptionManager()),
                throwingResolver
            );

            expect(urls).toBeInstanceOf(UrlGenerator);
            expect(resolverCallCount).toBe(0);
        });

        test("a relative ({ absolute: false }) URL reads app.url once, for the path it holds, and shares the cache with absolute URLs", () => {
            // A path-only URL is put under the path app.url holds, so it reads
            // app.url too; the read is cached like an absolute URL's, so one
            // resolver call serves every URL that follows, of either form.
            let resolverCallCount = 0;
            const countingResolver = (): string => {
                resolverCallCount += 1;
                return APPLICATION_BASE_URL;
            };

            const urls = buildUrlGenerator(countingResolver);

            expect(urls.to("/docs", undefined, { absolute: false })).toBe("/docs");
            expect(urls.route("users.show", { id: 7 }, { absolute: false })).toBe("/users/7");
            expect(urls.to("/docs")).toBe("https://app.test/docs");
            expect(resolverCallCount).toBe(1);
        });

        test("a relative URL is put under the path app.url holds, so an app served below a path links within it", () => {
            // With app.url at https://app.test/shop the absolute URL is
            // https://app.test/shop/users/7, and the path-only one must be the
            // same path, or a link written with it would leave the app.
            const urls = buildUrlGenerator(() => "https://app.test/shop");

            expect(urls.route("users.show", { id: 7 }, { absolute: false })).toBe("/shop/users/7");
            expect(urls.to("/docs", { page: 2 }, { absolute: false })).toBe("/shop/docs?page=2");
            expect(urls.route("users.show", { id: 7 })).toBe("https://app.test/shop/users/7");
        });

        test("a closing slash on app.url's path is not doubled in a relative URL, nor are two", () => {
            // The base URL loses one closing slash as it is normalised; the
            // path read from it loses the next, so neither form doubles one.
            expect(buildUrlGenerator(() => "https://app.test/shop/").to("/docs", undefined, { absolute: false })).toBe("/shop/docs");
            expect(buildUrlGenerator(() => "https://app.test/shop//").to("/docs", undefined, { absolute: false })).toBe("/shop/docs");
        });

        test("a relative URL stays on the application's origin whatever path app.url holds — a configured '//host' path cannot make it protocol-relative", () => {
            // `new URL("https://app.test//evil.com").pathname` is "//evil.com":
            // joined as it is, the link would be //evil.com/docs, which a
            // browser reads as another host. The joined path is coerced again.
            const urls = buildUrlGenerator(() => "https://app.test//evil.com");

            const generated = urls.to("/docs", undefined, { absolute: false });

            expect(generated).toBe("/evil.com/docs");
            expect(generated.startsWith("//")).toBe(false);
        });

        test("a relative URL fails loud with InvalidApplicationUrlError when app.url cannot be parsed, naming the reason and keeping the cause", () => {
            const urls = buildUrlGenerator(() => "not a url");

            let caught: unknown = null;

            try
            {
                urls.to("/docs", undefined, { absolute: false });
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidApplicationUrlError);
            expect((caught as Error).message).toContain("the path it holds cannot be read");
            expect((caught as Error).cause).toBeInstanceOf(TypeError);
        });

        test("invokes the app.url resolver exactly once on the first absolute URL, then serves cached value for subsequent ones", () => {
            // resolveApplicationUrl caches on first use, so the resolver runs once
            // no matter how many absolute URLs follow — across to(), route() and
            // action() alike.
            let resolverCallCount = 0;
            const countingResolver = (): string => {
                resolverCallCount += 1;
                return APPLICATION_BASE_URL;
            };

            const urls = buildUrlGenerator(countingResolver);

            // Not called until the first absolute URL is requested.
            expect(resolverCallCount).toBe(0);

            expect(urls.to("/one")).toBe("https://app.test/one");
            expect(resolverCallCount).toBe(1);

            // Subsequent absolute URLs reuse the memoised base — count stays at 1.
            expect(urls.route("users.show", { id: 1 })).toBe("https://app.test/users/1");
            expect(urls.action(UrlGeneratorTestController.show, { id: 2 })).toBe(
                "https://app.test/controller/users/2"
            );
            expect(urls.to("/two")).toBe("https://app.test/two");

            expect(resolverCallCount).toBe(1);
        });

        test("a relative URL requested AFTER an absolute one still does not re-invoke the resolver", () => {
            // Once cached, mixing relative and absolute generation must not perturb
            // the single-call guarantee — the relative branch never reaches the
            // resolver, and the absolute branch reuses the cache.
            let resolverCallCount = 0;
            const countingResolver = (): string => {
                resolverCallCount += 1;
                return APPLICATION_BASE_URL;
            };

            const urls = buildUrlGenerator(countingResolver);

            urls.to("/absolute-first");
            expect(resolverCallCount).toBe(1);

            expect(urls.to("/relative", undefined, { absolute: false })).toBe("/relative");
            expect(resolverCallCount).toBe(1);
        });

        test("memoises the FIRST resolved value even when the resolver would return a different value on a later call", () => {
            // The cache is keyed on first resolution; a resolver that mutates its
            // return value proves the generator pins the first value and never asks
            // again — base URL is stable for the generator's lifetime.
            const baseUrls = ["https://first.test", "https://second.test"];
            let resolverCallCount = 0;
            const mutatingResolver = (): string => {
                const value = baseUrls[resolverCallCount] ?? "https://overflow.test";
                resolverCallCount += 1;
                return value;
            };

            const urls = buildUrlGenerator(mutatingResolver);

            expect(urls.to("/one")).toBe("https://first.test/one");
            // If the resolver were called again, this would read https://second.test.
            expect(urls.to("/two")).toBe("https://first.test/two");
            expect(resolverCallCount).toBe(1);
        });
    });

    describe("empty app.url (the opt-out) at use time", () => {

        test("building an ABSOLUTE URL throws InvalidApplicationUrlError when app.url resolved to the empty-string opt-out", () => {
            // Boot accepts app.url = "" as the explicit opt-out; at use, an absolute
            // build on that empty base must fail loud rather than silently emit a
            // relative URL where the caller asked for an absolute one.
            const urls = buildUrlGenerator(() => "");

            expect(() => urls.to("/dashboard")).toThrow(InvalidApplicationUrlError);
            expect(() => urls.to("/dashboard")).toThrow("'app.url' is empty");
        });

        test("a relative ({ absolute: false }) URL still works on the empty opt-out base — no throw", () => {
            // The opt-out only blocks ABSOLUTE builds; a relative URL on the
            // empty base holds no path to go under, so it stays available to an
            // opted-out app.
            const urls = buildUrlGenerator(() => "");

            expect(urls.to("/dashboard", undefined, { absolute: false })).toBe("/dashboard");
            expect(urls.route("users.show", { id: 1 }, { absolute: false })).toBe("/users/1");
        });

        test("route() and action() absolute builds also throw on the empty opt-out base", () => {
            // Every absolute exit funnels through the same base resolution, so the
            // empty-base guard fires uniformly — not just for to().
            const urls = buildUrlGenerator(() => "");

            expect(() => urls.route("users.show", { id: 1 })).toThrow(InvalidApplicationUrlError);
            expect(() => urls.action(UrlGeneratorTestController.show, { id: 1 })).toThrow(InvalidApplicationUrlError);
        });
    });

    describe("applicationBasePath — the path app.url holds", () => {
        // The View module and the server's start-up warning read the path
        // an application is served below: links go under it, and a front
        // end below a path is warned about.
        test.each([
            ["a path", "https://example.test/shop", "/shop"],
            ["a path with a closing slash", "https://example.test/shop/", "/shop"],
            ["a nested path", "https://example.test/apps/shop", "/apps/shop"],
            ["the root", "https://example.test", ""],
            ["the root with a slash", "https://example.test/", ""],
            ["the empty opt-out", "", ""],
        ])("is read from an app.url with %s", (_label, applicationUrl, basePath) => {
            expect(buildUrlGenerator(() => applicationUrl).applicationBasePath).toBe(basePath);
        });

        test("is read once and kept, as app.url itself is", () => {
            let resolutions = 0;
            const urls = buildUrlGenerator(() => {
                resolutions += 1;

                return "https://example.test/shop";
            });

            expect([urls.applicationBasePath, urls.applicationBasePath]).toEqual(["/shop", "/shop"]);
            expect(resolutions).toBe(1);
        });
    });
});
