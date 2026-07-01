import { describe, expect, test } from "bun:test";
import { ConfigKeyMissingError } from "@voltis/modules/Config/ConfigKeyMissingError";
import { ConfigNamespaceCollisionError } from "@voltis/modules/Config/ConfigNamespaceCollisionError";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { ConfigSetError } from "@voltis/modules/Config/ConfigSetError";
import { ErrorResult, OkResult } from "@voltis/modules/Utilities/Result/Result";

function createPopulatedRepository(): ConfigRepository
{
    const repository = new ConfigRepository();
    repository.register("app", {
        name: "Example",
        port: 3000,
        debug: true,
        nested: {
            deep: {
                value: "reached",
            },
        },
    });
    repository.register("database", {
        connections: {
            default: "postgres",
            postgres: { host: "localhost", port: 5432 },
        },
    });

    return repository;
}

describe("ConfigRepository", () => {
    describe("register", () => {
        test("stores a namespace at the root of the tree, reachable by dot-notation lookup", () => {
            const repository = new ConfigRepository();

            repository.register("app", { port: 80 });

            expect(repository.get<number>("app.port")).toBe(80);
        });

        test("throws when registering a namespace that already exists (duplicate top-level config names fail fast)", () => {
            const repository = new ConfigRepository();

            repository.register("app", { port: 80 }, "config/app.ts");

            expect(() => repository.register("app", { port: 3000, name: "Next" }, "modules/App/AppModule.ts (config() hook)")).toThrow(
                ConfigNamespaceCollisionError
            );
            expect(repository.get<number>("app.port")).toBe(80);
            expect(repository.has("app.name")).toBe(false);
        });

        test("exposes the first registration source on ConfigNamespaceCollisionError for boot error reporting", () => {
            const repository = new ConfigRepository();
            repository.register("calendar", { defaultView: "month" }, "config/calendar.ts");

            try
            {
                repository.register("calendar", { defaultView: "week" }, "modules/Calendar/CalendarModule.ts (config() hook)");
                throw new Error("register should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(ConfigNamespaceCollisionError);
                const collisionError = error as ConfigNamespaceCollisionError;
                expect(collisionError.namespace).toBe("calendar");
                expect(collisionError.registeredBy).toBe("config/calendar.ts");
                expect(collisionError.message).toContain("config/calendar.ts");
            }
        });

        test("throws when the namespace is the empty string (invalid namespace)", () => {
            const repository = new ConfigRepository();

            expect(() => repository.register("", { port: 80 })).toThrow("empty namespace");
        });

        test("throws when a userland caller tries to register the reserved 'env' namespace", () => {
            // 'env' is pre-registered by ConfigBootstrapper to hold validated environment variables.
            // Allowing userland to claim it would silently overwrite config('env.*') — a hard-to-debug
            // runtime surprise. Fail at registration time with a clear explanation instead.
            const repository = new ConfigRepository();

            expect(() => repository.register("env", { custom: true })).toThrow(/reserved by the Voltis framework/);
        });

        test("includes actionable guidance in the reserved-namespace error message", () => {
            const repository = new ConfigRepository();

            try
            {
                repository.register("env", { custom: true });
                throw new Error("register should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(Error);
                const message = (error as Error).message;
                expect(message).toContain("env");
                expect(message).toContain("reserved");
                expect(message).toContain("config('env.*')");
            }
        });

        test("throws when the namespace contains a dot (namespaces must be single path segments)", () => {
            // 'app.port' as a namespace would collide with the dot-notation lookup grammar
            // and produce ambiguous reads. Enforce single-segment namespaces at registration time.
            const repository = new ConfigRepository();

            expect(() => repository.register("app.port", 80)).toThrow("contains a dot");
        });

        test.each([
            ["__proto__"],
            ["constructor"],
            ["prototype"],
        ])("throws when registering the prototype-pollution segment %p as a namespace", (namespace) => {
            const repository = new ConfigRepository();

            expect(() => repository.register(namespace, {})).toThrow("prototype pollution");
        });

        test("accepts non-object values (strings, numbers, booleans, null) as the namespace value", () => {
            const repository = new ConfigRepository();

            repository.register("stringValue", "hello");
            repository.register("numberValue", 42);
            repository.register("booleanValue", true);
            repository.register("nullValue", null);

            expect(repository.get<string>("stringValue")).toBe("hello");
            expect(repository.get<number>("numberValue")).toBe(42);
            expect(repository.get<boolean>("booleanValue")).toBe(true);
            expect(repository.get<null>("nullValue")).toBeNull();
        });
    });

    describe("get (no default)", () => {
        test("returns the value at a single-segment key when it exists", () => {
            const repository = createPopulatedRepository();

            expect(repository.get<Record<string, unknown>>("app")).toEqual({
                name: "Example",
                port: 3000,
                debug: true,
                nested: { deep: { value: "reached" } },
            });
        });

        test("returns the value at a deeply nested dot-notation key", () => {
            const repository = createPopulatedRepository();

            expect(repository.get<string>("app.nested.deep.value")).toBe("reached");
        });

        test("returns undefined when the top-level namespace does not exist", () => {
            const repository = createPopulatedRepository();

            expect(repository.get("missing")).toBeUndefined();
        });

        test("returns undefined when a nested segment does not exist", () => {
            const repository = createPopulatedRepository();

            expect(repository.get("app.missing")).toBeUndefined();
            expect(repository.get("app.nested.missing")).toBeUndefined();
        });

        test("returns undefined when traversal hits a non-plain-object (e.g. a primitive leaf)", () => {
            // Walking through `app.port` (a number) with further segments like `app.port.x`
            // should cleanly return undefined, not throw.
            const repository = createPopulatedRepository();

            expect(repository.get("app.port.nonsense")).toBeUndefined();
        });

        test("returns undefined for an empty key string (defensive edge case)", () => {
            const repository = createPopulatedRepository();

            expect(repository.get("")).toBeUndefined();
        });
    });

    describe("get (with default)", () => {
        test("returns the resolved value when the key exists, ignoring the provided default", () => {
            const repository = createPopulatedRepository();

            expect(repository.get<number>("app.port", 9999)).toBe(3000);
        });

        test("returns the default when the key does not exist", () => {
            const repository = createPopulatedRepository();

            expect(repository.get<string>("app.missing", "fallback")).toBe("fallback");
        });

        test("returns the default when a nested segment resolves to an object that does not carry the next segment", () => {
            const repository = createPopulatedRepository();

            expect(repository.get<string>("app.nested.missing", "fallback")).toBe("fallback");
        });
    });

    describe("getOrFail", () => {
        test("returns the resolved value when the key exists (same as get in the happy path)", () => {
            const repository = createPopulatedRepository();

            expect(repository.getOrFail<number>("app.port")).toBe(3000);
        });

        test("throws ConfigKeyMissingError when the key does not exist", () => {
            const repository = createPopulatedRepository();

            expect(() => repository.getOrFail("app.missing")).toThrow(ConfigKeyMissingError);
        });

        test("attaches the missing key to the thrown error so callers can inspect error.key", () => {
            const repository = createPopulatedRepository();

            try
            {
                repository.getOrFail("database.connections.mysql");
                throw new Error("getOrFail should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(ConfigKeyMissingError);
                expect((error as ConfigKeyMissingError).key).toBe("database.connections.mysql");
            }
        });
    });

    describe("tryGet (Result-returning variant of getOrFail)", () => {
        // tryGet is the first userland-facing demonstration of the
        // framework Result type. The contract is: same exception class as
        // getOrFail (ConfigKeyMissingError), same lookup semantics —
        // the only difference is the delivery mechanism. Calling
        // .unwrap() on the result must reproduce getOrFail exactly.

        test("returns Result.ok carrying the resolved value when the key exists", () => {
            const repository = createPopulatedRepository();

            const result = repository.tryGet<number>("app.port");

            expect(result).toBeInstanceOf(OkResult);
            expect(result.ok).toBe(true);
            expect(result.unwrap()).toBe(3000);
        });

        test("returns Result.error carrying ConfigKeyMissingError when the key does not exist", () => {
            const repository = createPopulatedRepository();

            const result = repository.tryGet("database.connections.mysql");

            expect(result).toBeInstanceOf(ErrorResult);
            expect(result.ok).toBe(false);
            expect(result.error).toBeInstanceOf(ConfigKeyMissingError);
        });

        test("the error attached on miss carries the requested key — same shape getOrFail would have thrown", () => {
            // The whole point of "one error taxonomy": tryGet must not
            // construct a different error class than getOrFail. A caller
            // who chooses .unwrap() on the result needs to see exactly
            // the same exception they would have caught from getOrFail.
            const repository = createPopulatedRepository();

            const result = repository.tryGet("database.connections.mysql");

            expect(result.error?.key).toBe("database.connections.mysql");
        });

        test("calling .unwrap() on the error result re-throws the held ConfigKeyMissingError — reproducing getOrFail exactly", () => {
            const repository = createPopulatedRepository();

            const result = repository.tryGet("database.connections.mysql");

            expect(() => result.unwrap()).toThrow(ConfigKeyMissingError);
        });

        test("works for nested keys identically to getOrFail (delegates to the same lookup path)", () => {
            const repository = createPopulatedRepository();

            const result = repository.tryGet<string>("app.nested.deep.value");

            expect(result.ok).toBe(true);
            expect(result.unwrap()).toBe("reached");
        });

        test("returns Result.error for an empty key — consistent with getOrFail rejecting empty paths", () => {
            const repository = createPopulatedRepository();

            const result = repository.tryGet("");

            expect(result.ok).toBe(false);
            expect(result.error).toBeInstanceOf(ConfigKeyMissingError);
        });
    });

    describe("has", () => {
        test("returns true for a key that resolves to a defined value", () => {
            const repository = createPopulatedRepository();

            expect(repository.has("app")).toBe(true);
            expect(repository.has("app.port")).toBe(true);
            expect(repository.has("app.nested.deep.value")).toBe(true);
        });

        test("returns false for a key that does not resolve", () => {
            const repository = createPopulatedRepository();

            expect(repository.has("missing")).toBe(false);
            expect(repository.has("app.missing")).toBe(false);
        });

        test("returns false for an empty key string", () => {
            const repository = createPopulatedRepository();

            expect(repository.has("")).toBe(false);
        });

        test("distinguishes a present null value from a missing key (null is still 'has'd)", () => {
            // `has` is a presence check, not a truthiness check. Registered nulls must be reported.
            const repository = new ConfigRepository();
            repository.register("feature", { enabled: null });

            expect(repository.has("feature.enabled")).toBe(true);
        });
    });

    describe("set", () => {
        test("sets a single-segment key at the root of the tree", () => {
            const repository = new ConfigRepository();

            repository.set("simple", "hello");

            expect(repository.get<string>("simple")).toBe("hello");
        });

        test("overwrites an existing value at an existing key", () => {
            const repository = createPopulatedRepository();

            repository.set("app.port", 4000);

            expect(repository.get<number>("app.port")).toBe(4000);
        });

        test("creates missing intermediate object nodes when writing a deep key", () => {
            const repository = new ConfigRepository();

            repository.set("app.nested.new.value", 1);

            expect(repository.get<number>("app.nested.new.value")).toBe(1);
        });

        test("throws when a deeper write would clobber an existing primitive leaf by default", () => {
            // If `app.port` is 3000 and the user calls set('app.port.secure', true),
            // silently replacing the number with an object would hide a bug. Default
            // behaviour must fail loudly unless overwrite is explicitly requested.
            const repository = new ConfigRepository();
            repository.register("app", { port: 3000 });

            expect(() => repository.set("app.port.secure", true)).toThrow(ConfigSetError);
            expect(repository.get<number>("app.port")).toBe(3000);
            expect(repository.get<boolean>("app.port.secure")).toBeUndefined();
        });

        test("throws with the blocked path when a deeper write would clobber a non-object leaf", () => {
            const repository = new ConfigRepository();
            repository.register("app", { port: 3000 });

            try
            {
                repository.set("app.port.secure", true);
                throw new Error("set should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(ConfigSetError);
                expect((error as ConfigSetError).key).toBe("app.port.secure");
                expect((error as ConfigSetError).blockedPath).toBe("app.port");
                expect((error as ConfigSetError).message).toContain("{ overwrite: true }");
            }
        });

        test("throws when a deeper write would clobber an existing array leaf by default", () => {
            const repository = new ConfigRepository();
            repository.register("app", { tags: ["admin", "internal"] });

            expect(() => repository.set("app.tags.primary", "admin")).toThrow(ConfigSetError);
            expect(repository.get<readonly string[]>("app.tags")).toEqual(["admin", "internal"]);
        });

        test("throws when a deeper write would clobber an existing null leaf by default", () => {
            const repository = new ConfigRepository();
            repository.register("app", { cache: null });

            expect(() => repository.set("app.cache.driver", "memory")).toThrow(ConfigSetError);
            expect(repository.get<null>("app.cache")).toBeNull();
        });

        test("allows clobbering a non-object leaf when overwrite is explicitly enabled", () => {
            const repository = new ConfigRepository();
            repository.register("app", { port: 3000 });

            repository.set("app.port.secure", true, { overwrite: true });

            expect(repository.get<boolean>("app.port.secure")).toBe(true);
            expect(repository.get<Record<string, unknown>>("app.port")).toEqual({ secure: true });
        });

        test("throws when a key contains __proto__ and does not pollute Object.prototype", () => {
            const repository = new ConfigRepository();
            repository.register("app", {});

            try
            {
                expect(() => repository.set("app.__proto__.polluted", true)).toThrow("prototype pollution");
                expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            }
            finally
            {
                delete (Object.prototype as Record<string, unknown>).polluted;
            }
        });

        test("throws when a key contains constructor.prototype even when overwrite is explicitly enabled", () => {
            const repository = new ConfigRepository();
            repository.register("app", {});

            try
            {
                expect(() => repository.set(
                    "app.constructor.prototype.polluted",
                    true,
                    { overwrite: true }
                )).toThrow("prototype pollution");
                expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            }
            finally
            {
                delete (Object.prototype as Record<string, unknown>).polluted;
            }
        });

        test("throws when a key contains prototype as any path segment", () => {
            const repository = new ConfigRepository();
            repository.register("app", {});

            expect(() => repository.set("app.prototype.value", true)).toThrow("prototype pollution");
        });

        test("throws a clear error when setting a key inside a reserved namespace", () => {
            const repository = new ConfigRepository();

            expect(() => repository.set("env.DB_HOST", "localhost")).toThrow(
                "Cannot set config key 'env.DB_HOST' — the 'env' namespace is reserved by the Voltis framework."
            );
        });

        test("throws for a reserved namespace at the top level as well", () => {
            const repository = new ConfigRepository();

            expect(() => repository.set("env", {})).toThrow(
                "Cannot set config key 'env' — the 'env' namespace is reserved by the Voltis framework."
            );
        });

        test("throws for an empty key (regression: empty keys would otherwise write nothing silently)", () => {
            const repository = new ConfigRepository();

            expect(() => repository.set("", "value")).toThrow("empty key");
        });

        test("is in-memory only — set values survive in the same repository instance but are never persisted to disk", () => {
            const repository = new ConfigRepository();
            repository.register("app", { timezone: "UTC" });

            repository.set("app.timezone", "America/Chicago");

            expect(repository.get<string>("app.timezone")).toBe("America/Chicago");
        });
    });

    describe("dot-notation lookup edge cases", () => {
        test("treats hasOwnProperty-style prototype pollution attempts as unreachable keys", () => {
            // The lookup uses Object.prototype.hasOwnProperty.call to avoid treating inherited
            // properties (like toString) as valid resolved values. This test pins that.
            const repository = new ConfigRepository();
            repository.register("app", {});

            expect(repository.has("app.toString")).toBe(false);
            expect(repository.has("app.constructor")).toBe(false);
            expect(repository.has("app.__proto__")).toBe(false);
        });

        test("treats an array stored at a namespace as a leaf (subsequent dotted lookups return undefined)", () => {
            // Arrays are objects, but the plain-object check explicitly excludes them so
            // numeric-index traversal semantics do not leak into the config grammar.
            const repository = new ConfigRepository();
            repository.register("tags", ["a", "b", "c"]);

            expect(repository.get<readonly string[]>("tags")).toEqual(["a", "b", "c"]);
            expect(repository.get("tags.0")).toBeUndefined();
        });
    });
});
