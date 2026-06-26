import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { NamedRouteRegistry } from "@voltis/modules/Http/Routing/NamedRouteRegistry";
import { DuplicateRouteNameError } from "@voltis/modules/Http/Routing/Errors/DuplicateRouteNameError";
import { UnknownRouteNameError } from "@voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";
import { RoutePatternSegmentKind } from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";
import { createRouteDefinition } from "@voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

// NamedRouteRegistry is the compile-time index of addressable (named) routes,
// the lookup half of reverse routing. These tests construct RouteDefinition[]
// directly via the helper — modelling named / unnamed / prefixed routes through
// the metadata.name + metadata.namePrefix fields — rather than going through the
// Router or the .name() builder API (which a separate suite owns).
describe("NamedRouteRegistry", () => {

    describe("build — which routes become addressable", () => {

        test("indexes a route that carries its own metadata.name", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            expect(registry.has("users.index")).toBe(true);
            expect(registry.find("users.index")).not.toBeNull();
        });

        test("skips a route with no own name — an unnamed route is never addressable", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/health"),
            ]);

            // The route exists in the definition list but, having no own name,
            // it cannot enter the reverse-routing index under any key.
            expect(registry.has("health")).toBe(false);
            expect(registry.find("health")).toBeNull();
        });

        test("skips a route that has a namePrefix but no own name — a group prefix alone never registers a route", () => {
            // A group name prefix (e.g. an `admin` group) decorates routes but is
            // not itself a route name. Without an own `.name(...)` the route stays
            // unaddressable even though it inherited a prefix.
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/admin/dashboard", {
                    namePrefix: "admin",
                    name: null,
                }),
            ]);

            expect(registry.has("admin")).toBe(false);
            expect(registry.find("admin")).toBeNull();
        });

        test("indexes only the named routes when named, unnamed, and prefix-only routes are mixed", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
                createRouteDefinition(HttpMethod.GET, "/health"),
                createRouteDefinition(HttpMethod.GET, "/admin/dashboard", {
                    namePrefix: "admin",
                    name: null,
                }),
                createRouteDefinition(HttpMethod.GET, "/admin/users", {
                    namePrefix: "admin",
                    name: "users.show",
                }),
            ]);

            // Two named routes are addressable; the unnamed and prefix-only ones are not.
            expect(registry.has("users.index")).toBe(true);
            expect(registry.has("admin.users.show")).toBe(true);
            expect(registry.has("health")).toBe(false);
            expect(registry.has("admin")).toBe(false);
        });
    });

    describe("build — resolved full name (prefix joined to own name)", () => {

        test("uses the own name verbatim as the resolved name when there is no prefix", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users/:id", {
                    namePrefix: null,
                    name: "users.show",
                }),
            ]);

            expect(registry.has("users.show")).toBe(true);
            // The own name with no prefix is keyed exactly as written.
            expect(registry.find("users.show")?.name).toBe("users.show");
        });

        test("joins prefix and own name with a dot — prefix 'admin' + name 'users.show' resolves to 'admin.users.show'", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/admin/users/:id", {
                    namePrefix: "admin",
                    name: "users.show",
                }),
            ]);

            expect(registry.has("admin.users.show")).toBe(true);
            expect(registry.find("admin.users.show")?.name).toBe("admin.users.show");

            // It is addressable ONLY under the joined name, never under the bare own name.
            expect(registry.has("users.show")).toBe(false);
        });

        test("joins an already-dotted accumulated prefix to a dotted own name", () => {
            // Nested groups accumulate a dotted prefix (admin -> admin.users);
            // joining must still produce a single dot-separated chain.
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/admin/users/:id/edit", {
                    namePrefix: "admin.users",
                    name: "edit",
                }),
            ]);

            expect(registry.has("admin.users.edit")).toBe(true);
            expect(registry.find("admin.users.edit")?.name).toBe("admin.users.edit");
        });
    });

    describe("build — duplicate resolved names fail loud", () => {

        test("rejects two routes that resolve to the same full name — DuplicateRouteNameError naming the collision", () => {
            const buildWithCollision = () => {
                NamedRouteRegistry.build([
                    createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
                    createRouteDefinition(HttpMethod.POST, "/users", { name: "users.index" }),
                ]);
            };

            // Pin the path: it must be the duplicate-name guard, not some other
            // failure — assert the specific error type and that the offending
            // resolved name appears in the message.
            expect(buildWithCollision).toThrow(DuplicateRouteNameError);
            expect(buildWithCollision).toThrow("users.index");

            let thrown: unknown;
            try
            {
                buildWithCollision();
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(DuplicateRouteNameError);
            expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
            if (thrown instanceof DuplicateRouteNameError)
            {
                expect(thrown.routeName).toBe("users.index");
                expect(thrown.code).toBe("duplicate-route-name");
            }
        });

        test("rejects a collision produced by prefix + own name resolving to an identical full name", () => {
            // One route is named directly 'admin.users.index'; another inherits the
            // 'admin' prefix and is named 'users.index'. Both resolve to the same
            // full name, which is the ambiguity the guard exists to catch.
            const buildWithResolvedCollision = () => {
                NamedRouteRegistry.build([
                    createRouteDefinition(HttpMethod.GET, "/admin/users", {
                        namePrefix: "admin",
                        name: "users.index",
                    }),
                    createRouteDefinition(HttpMethod.GET, "/admin/users/all", {
                        namePrefix: null,
                        name: "admin.users.index",
                    }),
                ]);
            };

            expect(buildWithResolvedCollision).toThrow(DuplicateRouteNameError);

            let thrown: unknown;
            try
            {
                buildWithResolvedCollision();
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(DuplicateRouteNameError);
            if (thrown instanceof DuplicateRouteNameError)
            {
                expect(thrown.routeName).toBe("admin.users.index");
            }
        });

        test("does NOT treat distinct resolved names as a collision even when own names match across different prefixes", () => {
            // Two routes share the own name 'index' but live under different
            // prefixes, so their resolved names differ — no collision should fire.
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/admin/users", {
                    namePrefix: "admin",
                    name: "index",
                }),
                createRouteDefinition(HttpMethod.GET, "/shop/products", {
                    namePrefix: "shop",
                    name: "index",
                }),
            ]);

            expect(registry.has("admin.index")).toBe(true);
            expect(registry.has("shop.index")).toBe(true);
        });
    });

    describe("find — non-throwing lookup", () => {

        test("returns the entry for a registered name", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users/:id", { name: "users.show" }),
            ]);

            const entry = registry.find("users.show");

            expect(entry).not.toBeNull();
            expect(entry?.name).toBe("users.show");
        });

        test("returns null for an unregistered name rather than throwing", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            expect(registry.find("users.destroy")).toBeNull();
        });

        test("returns null for the empty string when no route is named with it", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            expect(registry.find("")).toBeNull();
            expect(registry.has("")).toBe(false);
        });
    });

    describe("has — membership predicate", () => {

        test("reports true for a registered name and false for an absent one", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            expect(registry.has("users.index")).toBe(true);
            expect(registry.has("users.show")).toBe(false);
        });

        test("is empty for a registry built from no definitions", () => {
            const registry = NamedRouteRegistry.build([]);

            expect(registry.has("anything")).toBe(false);
            expect(registry.find("anything")).toBeNull();
        });
    });

    describe("requireByName — strict lookup", () => {

        test("returns the entry for a registered name", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users/:id", { name: "users.show" }),
            ]);

            const entry = registry.requireByName("users.show");

            expect(entry.name).toBe("users.show");
        });

        test("throws UnknownRouteNameError naming the missing route — not a generic throw", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            const lookupMissing = () => registry.requireByName("users.destroy");

            // Pin the path: the strict lookup must fail with the unknown-name
            // error specifically, carrying the offending name.
            expect(lookupMissing).toThrow(UnknownRouteNameError);
            expect(lookupMissing).toThrow("users.destroy");

            let thrown: unknown;
            try
            {
                lookupMissing();
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(UnknownRouteNameError);
            expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
            if (thrown instanceof UnknownRouteNameError)
            {
                expect(thrown.routeName).toBe("users.destroy");
                expect(thrown.code).toBe("unknown-route-name");
            }
        });

        test("throws UnknownRouteNameError for the bare own name of a route that is only addressable under its prefixed full name", () => {
            // Regression: a prefixed route must NOT be reachable by its own name
            // alone. Asking for the bare name is an unknown-route lookup, not a hit.
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/admin/users", {
                    namePrefix: "admin",
                    name: "users.index",
                }),
            ]);

            const lookupBareName = () => registry.requireByName("users.index");

            expect(lookupBareName).toThrow(UnknownRouteNameError);
            expect(lookupBareName).toThrow("users.index");
            // The prefixed full name still resolves, proving the route is indexed —
            // only the bare-name lookup is rejected.
            expect(registry.requireByName("admin.users.index").name).toBe("admin.users.index");
        });
    });

    describe("entry shape — name, path, method, and parsed segments", () => {

        test("populates name (resolved), path (normalised), and method on a static route", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.POST, "/users", {
                    namePrefix: "admin",
                    name: "users.store",
                }),
            ]);

            const entry = registry.requireByName("admin.users.store");

            expect(entry.name).toBe("admin.users.store");
            expect(entry.path).toBe("/users");
            expect(entry.method).toBe(HttpMethod.POST);
        });

        test("parses dynamic path segments into the entry — static literal followed by a named param", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users/:id", { name: "users.show" }),
            ]);

            const entry = registry.requireByName("users.show");

            expect(entry.segments).toHaveLength(2);

            const [firstSegment, secondSegment] = entry.segments;
            expect(firstSegment.kind).toBe(RoutePatternSegmentKind.STATIC);
            if (firstSegment.kind === RoutePatternSegmentKind.STATIC)
            {
                expect(firstSegment.literal).toBe("users");
            }

            expect(secondSegment.kind).toBe(RoutePatternSegmentKind.PARAM);
            if (secondSegment.kind === RoutePatternSegmentKind.PARAM)
            {
                expect(secondSegment.name).toBe("id");
                expect(secondSegment.optional).toBe(false);
            }
        });

        test("captures an optional param segment in the parsed entry", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/posts/:slug?", { name: "posts.show" }),
            ]);

            const entry = registry.requireByName("posts.show");
            const paramSegment = entry.segments[entry.segments.length - 1];

            expect(paramSegment.kind).toBe(RoutePatternSegmentKind.PARAM);
            if (paramSegment.kind === RoutePatternSegmentKind.PARAM)
            {
                expect(paramSegment.name).toBe("slug");
                expect(paramSegment.optional).toBe(true);
            }
        });

        test("produces an empty segment list for a named root route", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/", { name: "home" }),
            ]);

            const entry = registry.requireByName("home");

            expect(entry.path).toBe("/");
            expect(entry.segments).toHaveLength(0);
        });
    });

    describe("edge cases — unusual but legal route names", () => {

        test("indexes a name containing emoji where the key length is in UTF-16 code units", () => {
            // "🙂" is a surrogate pair: "🙂".length === 2. The registry keys on the
            // raw string, so it must round-trip the exact code units, not a count.
            const emojiName = "section.🙂";
            expect(emojiName.length).toBe(10); // "section." (8 code units) + surrogate pair (2) === 10.

            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/section", { name: emojiName }),
            ]);

            expect(registry.has(emojiName)).toBe(true);
            expect(registry.requireByName(emojiName).name).toBe(emojiName);
            // A lookup with only the BMP prefix must miss — no truncation at the surrogate.
            expect(registry.find("section.")).toBeNull();
        });

        test("treats a precomposed name and its NFD-decomposed twin as distinct keys — no silent Unicode normalisation", () => {
            // "café" precomposed (U+00E9) vs decomposed ("cafe" + U+0301 combining
            // acute). They render identically but are different code-unit sequences;
            // the registry must not normalise them together.
            const precomposed = "café.index";
            const decomposed = "café.index";
            expect(precomposed).not.toBe(decomposed);

            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/cafe-a", { name: precomposed }),
                createRouteDefinition(HttpMethod.GET, "/cafe-b", { name: decomposed }),
            ]);

            expect(registry.has(precomposed)).toBe(true);
            expect(registry.has(decomposed)).toBe(true);
            expect(registry.find(precomposed)?.path).toBe("/cafe-a");
            expect(registry.find(decomposed)?.path).toBe("/cafe-b");
        });

        test("indexes a very long route name verbatim", () => {
            const longName = "a".repeat(5000);

            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/long", { name: longName }),
            ]);

            expect(registry.has(longName)).toBe(true);
            expect(registry.requireByName(longName).name.length).toBe(5000);
        });

        test("indexes a name containing a NUL control code point as a distinct key", () => {
            // Written as an escape so the source stays plain-text; the runtime key
            // is byte-identical to a literal NUL.
            const nameWithNul = "audit\x00.write";
            expect(nameWithNul.charCodeAt(5)).toBe(0);

            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/audit", { name: nameWithNul }),
            ]);

            expect(registry.has(nameWithNul)).toBe(true);
            // The visually-similar name without the NUL must not collide with it.
            expect(registry.has("audit.write")).toBe(false);
        });
    });

    describe("edge cases — prototype-pollution-shaped keys", () => {

        test("does not report inherited Object.prototype keys as registered route names", () => {
            // The index is a Map (not a plain object), so dangerous string keys like
            // '__proto__' / 'constructor' must be treated as ordinary, absent keys —
            // never as inherited prototype members masquerading as registered routes.
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/users", { name: "users.index" }),
            ]);

            expect(registry.has("__proto__")).toBe(false);
            expect(registry.has("constructor")).toBe(false);
            expect(registry.has("toString")).toBe(false);
            expect(registry.find("__proto__")).toBeNull();
        });

        test("indexes and resolves a route literally named '__proto__' without polluting the prototype chain", () => {
            const registry = NamedRouteRegistry.build([
                createRouteDefinition(HttpMethod.GET, "/danger", { name: "__proto__" }),
            ]);

            expect(registry.has("__proto__")).toBe(true);
            expect(registry.requireByName("__proto__").path).toBe("/danger");

            // The dangerous key must be a normal route entry, not a mutation of the
            // shared object prototype.
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });
    });
});
