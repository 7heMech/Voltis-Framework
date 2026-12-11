import { describe, expect, test } from "bun:test";
import type { CookieResolver } from "#voltis/modules/Http/Cookies/CookieResolver";
import { PlainCookieResolver } from "#voltis/modules/Http/Cookies/PlainCookieResolver";

describe("PlainCookieResolver", () =>
{
    describe("resolve() — returns the raw value unchanged", () =>
    {
        test("a plain ASCII value is returned exactly as supplied", async () =>
        {
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolve("session", "abc123");

            expect(resolved).toBe("abc123");
        });

        test("the empty string round-trips as the empty string, not undefined", async () =>
        {
            // An empty cookie value is a legitimate plaintext, distinct from an
            // absent cookie. The null-object must not collapse "" to undefined.
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolve("flag", "");

            expect(resolved).toBe("");
            expect(resolved).not.toBeUndefined();
        });

        test("the cookie name has no bearing on the resolved value", async () =>
        {
            // The plaintext resolver applies no per-name policy — the same raw
            // value resolves identically regardless of which name carries it.
            const resolver = PlainCookieResolver.instance();

            const fromOneName = await resolver.resolve("__proto__", "payload");
            const fromAnotherName = await resolver.resolve("constructor", "payload");

            expect(fromOneName).toBe("payload");
            expect(fromAnotherName).toBe("payload");
        });

        test("prototype-pollution-shaped names and values never mutate Object.prototype", async () =>
        {
            // A null-object resolver must be inert: feeding it the classic
            // pollution keys as names AND values must not leak onto the prototype
            // chain. If it did, an unrelated plain object would gain `polluted`.
            const resolver = PlainCookieResolver.instance();

            await resolver.resolve("__proto__", "{\"polluted\":true}");
            await resolver.resolve("constructor", "{\"polluted\":true}");

            const untouchedObject: Record<string, unknown> = {};

            expect(untouchedObject.polluted).toBeUndefined();
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });

        test("a value identical to its cookie name is returned verbatim, not deduplicated or dropped", async () =>
        {
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolve("__proto__", "__proto__");

            expect(resolved).toBe("__proto__");
        });

        test("whitespace-only and control-character values are preserved exactly", async () =>
        {
            // The null-object never trims or sanitises — a tab/newline payload and
            // a run of spaces must round-trip byte-for-byte.
            const resolver = PlainCookieResolver.instance();

            await expect(resolver.resolve("ws", "   ")).resolves.toBe("   ");
            await expect(resolver.resolve("ctrl", "a\tb\nc")).resolves.toBe("a\tb\nc");
        });

        test("a multibyte unicode value with emoji and combining marks survives byte-for-byte", async () =>
        {
            // "🙂".length === 2 (surrogate pair) and a combining acute accent is a
            // separate code point — the resolver must not normalise or truncate.
            const resolver = PlainCookieResolver.instance();
            const rawValue = "café́-🙂-naïve";

            const resolved = await resolver.resolve("greeting", rawValue);

            expect(resolved).toBe(rawValue);
            expect(resolved?.length).toBe(rawValue.length);
        });

        test("a very long value is returned without truncation", async () =>
        {
            const resolver = PlainCookieResolver.instance();
            const rawValue = "x".repeat(100_000);

            const resolved = await resolver.resolve("blob", rawValue);

            expect(resolved).toBe(rawValue);
            expect(resolved?.length).toBe(100_000);
        });

        test("a value that looks like an encrypted/signed payload is still passed through verbatim", async () =>
        {
            // The plaintext resolver never attempts to decrypt — even a value that
            // resembles a MAC-prefixed token is treated as opaque plaintext.
            const resolver = PlainCookieResolver.instance();
            const rawValue = "v1.signed.aGVsbG8=.deadbeef";

            const resolved = await resolver.resolve("token", rawValue);

            expect(resolved).toBe(rawValue);
        });

        test("the method returns a genuine Promise so callers can await it", () =>
        {
            // The CookieResolver contract is Promise-returning; the null-object
            // must honour it even though it does no async work, or an awaiting
            // caller would receive a bare string and break.
            const resolver = PlainCookieResolver.instance();

            expect(resolver.resolve("session", "abc123")).toBeInstanceOf(Promise);
        });
    });

    describe("resolveSigned() — cannot verify a MAC without a key", () =>
    {
        test("a non-empty value resolves to undefined (the cookie is reported absent)", async () =>
        {
            // Without a key there is no way to authenticate the value, so the safe
            // null-object treats every signed cookie as if it were never sent.
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolveSigned("session", "abc123");

            expect(resolved).toBeUndefined();
        });

        test("the empty string also resolves to undefined", async () =>
        {
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolveSigned("flag", "");

            expect(resolved).toBeUndefined();
        });

        test("a multibyte unicode value resolves to undefined like any other", async () =>
        {
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolveSigned("greeting", "café-🙂");

            expect(resolved).toBeUndefined();
        });

        test("a very long value resolves to undefined — never partially returned", async () =>
        {
            const resolver = PlainCookieResolver.instance();

            const resolved = await resolver.resolveSigned("blob", "x".repeat(100_000));

            expect(resolved).toBeUndefined();
        });

        test("prototype-pollution-shaped names also resolve to undefined", async () =>
        {
            // No per-name escape hatch: even names that match Object internals get
            // the same unconditional "absent" treatment with no key carved out.
            const resolver = PlainCookieResolver.instance();

            await expect(resolver.resolveSigned("__proto__", "abc123")).resolves.toBeUndefined();
            await expect(resolver.resolveSigned("constructor", "abc123")).resolves.toBeUndefined();
        });

        test("the method returns a genuine Promise resolving to undefined", () =>
        {
            const resolver = PlainCookieResolver.instance();

            expect(resolver.resolveSigned("session", "abc123")).toBeInstanceOf(Promise);
        });
    });

    describe("instance() — shared singleton", () =>
    {
        test("repeated calls return the identical instance", () =>
        {
            expect(PlainCookieResolver.instance()).toBe(PlainCookieResolver.instance());
        });

        test("the singleton is a PlainCookieResolver", () =>
        {
            expect(PlainCookieResolver.instance()).toBeInstanceOf(PlainCookieResolver);
        });
    });

    describe("displayName — minification-safe identity", () =>
    {
        test("exposes a stable string literal rather than relying on the mangled constructor name", () =>
        {
            // Under `voltis build --minify` the class name collapses to a single
            // letter; diagnostics must read this explicit literal instead. Pin the
            // exact value so a rename that forgets to update it is caught.
            expect(PlainCookieResolver.displayName).toBe("PlainCookieResolver");
        });
    });

    describe("CookieResolver interface conformance", () =>
    {
        test("the singleton is assignable to a CookieResolver-typed binding", async () =>
        {
            // Compile-time conformance: if PlainCookieResolver drifts from the
            // CookieResolver contract this assignment stops type-checking. The
            // runtime assertions below confirm both methods are callable through
            // the interface surface.
            const resolver: CookieResolver = PlainCookieResolver.instance();

            await expect(resolver.resolve("name", "value")).resolves.toBe("value");
            await expect(resolver.resolveSigned("name", "value")).resolves.toBeUndefined();
        });
    });
});
