import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";

import type { CookieResolver } from "#voltis/modules/Http/Cookies/CookieResolver";
import { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { PlainCookieResolver } from "#voltis/modules/Http/Cookies/PlainCookieResolver";

/**
 * Integration tests for the cookie read surface on {@link HttpRequest}:
 * `cookie` / `signedCookie` / `hasCookie` / `cookieNames` / `cookieCount` /
 * `cookieBytes`, plus the {@link CookieResolver} threaded through
 * `RequestConnectionOptions.cookieResolver`.
 *
 * These drive the assembled request the way the kernel does — building a
 * request from a real `Request` carrying a `Cookie` header — rather than
 * unit-testing the parser or resolver in isolation (those have their own
 * suites). The focus here is the wiring: that the request parses the header
 * once, delegates value resolution to the injected resolver with the
 * (name, rawValue) pair, caches each resolution, and treats an
 * unresolvable cookie as absent.
 */

function requestWithCookieHeader(
    cookieHeader: string | null,
    cookieResolver?: CookieResolver
): HttpRequest
{
    const headers: Record<string, string> = {};

    if (cookieHeader !== null)
    {
        headers["Cookie"] = cookieHeader;
    }

    return testRequest(
        new Request("https://voltis.test/dashboard", { method: "GET", headers: headers }),
        cookieResolver === undefined ? {} : { cookieResolver: cookieResolver }
    );
}

/**
 * A hand-written resolver that records every (method, name, rawValue) call so
 * the caching contract can be asserted by call count, and lets each test
 * dictate exactly what `resolve` / `resolveSigned` return per name. Nothing in
 * here decrypts — it is a stand-in for `CookieManager` whose only job is to
 * prove the request delegates correctly and caches the answer.
 */
class RecordingCookieResolver implements CookieResolver
{
    public readonly resolveCalls: Array<{ name: string; rawValue: string }> = [];
    public readonly resolveSignedCalls: Array<{ name: string; rawValue: string }> = [];

    private readonly resolveAnswers: Map<string, string | undefined>;
    private readonly resolveSignedAnswers: Map<string, string | undefined>;

    public constructor(
        resolveAnswers: Map<string, string | undefined> = new Map(),
        resolveSignedAnswers: Map<string, string | undefined> = new Map()
    )
    {
        this.resolveAnswers = resolveAnswers;
        this.resolveSignedAnswers = resolveSignedAnswers;
    }

    public resolve(name: string, rawValue: string): Promise<string | undefined>
    {
        this.resolveCalls.push({ name: name, rawValue: rawValue });

        // A name with no explicit answer echoes the raw value, so a test that
        // only cares about delegation does not have to pre-seed every name.
        const answer = this.resolveAnswers.has(name)
            ? this.resolveAnswers.get(name)
            : rawValue;

        return Promise.resolve(answer);
    }

    public resolveSigned(name: string, rawValue: string): Promise<string | undefined>
    {
        this.resolveSignedCalls.push({ name: name, rawValue: rawValue });

        const answer = this.resolveSignedAnswers.has(name)
            ? this.resolveSignedAnswers.get(name)
            : undefined;

        return Promise.resolve(answer);
    }
}

describe("HttpRequest cookie accessors", () =>
{
    describe("default (PlainCookieResolver) resolution", () =>
    {
        test("cookie(name) resolves the raw value the client sent under that name", async () =>
        {
            // The plaintext resolver returns the parsed value unchanged, so a
            // request carrying `session=abc123` exposes "abc123" via cookie().
            const request = requestWithCookieHeader("session=abc123; theme=dark");

            expect(await request.cookie("session")).toBe("abc123");
            expect(await request.cookie("theme")).toBe("dark");
        });

        test("the default resolver is PlainCookieResolver when no cookieResolver option is supplied", async () =>
        {
            // The contract documented on RequestConnectionOptions: omitting the
            // resolver (direct construction in tests) falls back to the
            // no-crypto PlainCookieResolver, which echoes the raw value. We
            // prove the fallback is in force by reading a value back unchanged
            // — a different default would either decrypt or drop it.
            const plainResolverResult = await PlainCookieResolver.instance().resolve("token", "raw-value");
            const request = requestWithCookieHeader("token=raw-value");

            expect(plainResolverResult).toBe("raw-value");
            expect(await request.cookie("token")).toBe("raw-value");
        });

        test("signedCookie(name) returns undefined under the default resolver — it cannot verify a MAC without a key", async () =>
        {
            // PlainCookieResolver.resolveSigned has no key, so it reports every
            // signed cookie absent. This is the "treated as absent, never an
            // error" contract — a present cookie still reads undefined here.
            const request = requestWithCookieHeader("session=abc123");

            expect(await request.signedCookie("session")).toBeUndefined();
        });

        test("an absent cookie resolves to undefined rather than throwing", async () =>
        {
            const request = requestWithCookieHeader("session=abc123");

            expect(await request.cookie("does-not-exist")).toBeUndefined();
            expect(await request.signedCookie("does-not-exist")).toBeUndefined();
        });

        test("hasCookie(name) reports true for a present cookie and false for an absent one", () =>
        {
            const request = requestWithCookieHeader("session=abc123; theme=dark");

            expect(request.hasCookie("session")).toBe(true);
            expect(request.hasCookie("theme")).toBe(true);
            expect(request.hasCookie("missing")).toBe(false);
        });

        test("cookieNames() lists every cookie the request sent in header order", () =>
        {
            const request = requestWithCookieHeader("session=abc123; theme=dark; locale=en-GB");

            expect(request.cookieNames()).toEqual(["session", "theme", "locale"]);
        });

        test("cookieNames() returns an empty array when no Cookie header was sent", () =>
        {
            const request = requestWithCookieHeader(null);

            expect(request.cookieNames()).toEqual([]);
        });

        test("cookieCount() counts the number of name/value pairs", () =>
        {
            const request = requestWithCookieHeader("session=abc123; theme=dark; locale=en-GB");

            expect(request.cookieCount()).toBe(3);
        });

        test("cookieCount() is zero when no Cookie header was sent", () =>
        {
            const request = requestWithCookieHeader(null);

            expect(request.cookieCount()).toBe(0);
        });

        test("cookieBytes() equals the UTF-8 byte length of the raw Cookie header value", () =>
        {
            // cookieBytes measures the raw header, not the decoded values — it
            // is the figure that counts against the browser's per-domain
            // budget, so it must match Buffer.byteLength of exactly what
            // arrived on the wire.
            const cookieHeader = "session=abc123; theme=dark";
            const request = requestWithCookieHeader(cookieHeader);

            expect(request.cookieBytes()).toBe(Buffer.byteLength(cookieHeader, "utf8"));
        });

        test("cookieBytes() measures the raw on-the-wire header, counting every percent-escape byte", () =>
        {
            // HTTP header values are ISO-8859-1, so a multibyte cookie value
            // arrives percent-encoded on the wire ("%F0%9F%98%80" is 😀).
            // cookieBytes measures that raw header verbatim — every escape
            // byte counts — never the decoded value's byte length (4 for the
            // emoji). The two diverge sharply here, pinning that cookieBytes
            // reads the raw header and not the parsed map.
            const cookieHeader = "greeting=%F0%9F%98%80";
            const request = requestWithCookieHeader(cookieHeader);

            expect(request.cookieBytes()).toBe(Buffer.byteLength(cookieHeader, "utf8"));
            expect(request.cookieBytes()).toBe(cookieHeader.length); // header is pure ASCII once encoded
            expect(request.cookieBytes()).toBeGreaterThan(Buffer.byteLength("😀", "utf8"));
        });

        test("cookieBytes() is zero when no Cookie header was sent", () =>
        {
            const request = requestWithCookieHeader(null);

            expect(request.cookieBytes()).toBe(0);
        });
    });

    describe("delegation to an injected CookieResolver", () =>
    {
        test("cookie(name) delegates to the resolver with the cookie name and its raw parsed value, returning the resolver's answer", async () =>
        {
            // The resolver decides the resolved value. Here it maps the raw
            // ciphertext-looking value to a decrypted plaintext, and the request
            // must surface that plaintext — proving the request does not return
            // the raw value itself when a resolver is wired.
            const resolver = new RecordingCookieResolver(
                new Map([["session", "decrypted-user-42"]])
            );
            const request = requestWithCookieHeader("session=enc%3Aciphertext", resolver);

            const resolved = await request.cookie("session");

            expect(resolved).toBe("decrypted-user-42");
            expect(resolver.resolveCalls).toEqual([{ name: "session", rawValue: "enc:ciphertext" }]);
        });

        test("signedCookie(name) delegates to resolveSigned with the name and raw value, returning the verified value", async () =>
        {
            const resolver = new RecordingCookieResolver(
                new Map(),
                new Map([["session", "verified-payload"]])
            );
            const request = requestWithCookieHeader("session=payload.signature", resolver);

            const resolved = await request.signedCookie("session");

            expect(resolved).toBe("verified-payload");
            expect(resolver.resolveSignedCalls).toEqual([{ name: "session", rawValue: "payload.signature" }]);
        });

        test("cookie() and signedCookie() are independent surfaces — neither resolver method is invoked by the other accessor", async () =>
        {
            // A request that reads only the plaintext cookie must never trigger
            // signature verification (and vice versa). Pinning the separation
            // so a refactor that routed both through one method would surface.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("session=abc123", resolver);

            await request.cookie("session");

            expect(resolver.resolveCalls).toHaveLength(1);
            expect(resolver.resolveSignedCalls).toHaveLength(0);
        });

        test("a resolver that returns undefined surfaces as an absent cookie, not an error", async () =>
        {
            // A failed decrypt / verify is modelled as the resolver returning
            // undefined — the documented "treated as absent, never a throw"
            // contract. The request must pass that undefined straight through.
            const resolver = new RecordingCookieResolver(
                new Map([["session", undefined]])
            );
            const request = requestWithCookieHeader("session=tampered", resolver);

            expect(await request.cookie("session")).toBeUndefined();
            // The resolver WAS consulted — the undefined is its decision, not a
            // short-circuit on a missing cookie (the cookie is present).
            expect(resolver.resolveCalls).toEqual([{ name: "session", rawValue: "tampered" }]);
        });

        test("an absent cookie never reaches the resolver — resolution short-circuits to undefined", async () =>
        {
            // There is no raw value to resolve, so the request must not invoke
            // the resolver at all for a name the client did not send. This pins
            // the `rawValue === undefined ? undefined : resolve(...)` branch.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("session=abc123", resolver);

            const resolved = await request.cookie("absent");

            expect(resolved).toBeUndefined();
            expect(resolver.resolveCalls).toHaveLength(0);
            expect(resolver.resolveSignedCalls).toHaveLength(0);
        });

        test("signedCookie() for an absent cookie short-circuits to undefined without invoking resolveSigned", async () =>
        {
            // The same short-circuit guards the signed surface: a name the
            // client never sent has no raw value, so resolveSigned must not be
            // called. Pins the `rawValue === undefined` branch on signedCookie,
            // independently of the plaintext cookie() branch above.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("session=abc123", resolver);

            const resolved = await request.signedCookie("absent");

            expect(resolved).toBeUndefined();
            expect(resolver.resolveSignedCalls).toHaveLength(0);
            expect(resolver.resolveCalls).toHaveLength(0);
        });
    });

    describe("per-name resolution caching", () =>
    {
        test("repeated cookie(name) calls invoke the resolver at most once for that name", async () =>
        {
            // Resolution is cached per name so a decrypt runs once per request
            // even when a handler reads the same cookie several times. Three
            // reads, one resolver call.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("session=abc123", resolver);

            const first = await request.cookie("session");
            const second = await request.cookie("session");
            const third = await request.cookie("session");

            expect(first).toBe("abc123");
            expect(second).toBe("abc123");
            expect(third).toBe("abc123");
            expect(resolver.resolveCalls).toHaveLength(1);
        });

        test("a resolver returning undefined is cached as undefined — the second read does not re-invoke it", async () =>
        {
            // The cache must store the negative result too, otherwise a
            // tampered cookie would be re-decrypted on every access. The
            // implementation seeds the cache via `.has(name)`, so an undefined
            // value still counts as cached.
            const resolver = new RecordingCookieResolver(
                new Map([["session", undefined]])
            );
            const request = requestWithCookieHeader("session=tampered", resolver);

            expect(await request.cookie("session")).toBeUndefined();
            expect(await request.cookie("session")).toBeUndefined();
            expect(resolver.resolveCalls).toHaveLength(1);
        });

        test("signedCookie(name) caches independently of cookie(name) for the same name", async () =>
        {
            // The two surfaces keep separate caches keyed by name, so reading
            // both for one cookie invokes each resolver method exactly once and
            // each repeated read is served from its own cache.
            const resolver = new RecordingCookieResolver(
                new Map([["session", "plain-value"]]),
                new Map([["session", "signed-value"]])
            );
            const request = requestWithCookieHeader("session=raw", resolver);

            expect(await request.cookie("session")).toBe("plain-value");
            expect(await request.signedCookie("session")).toBe("signed-value");
            expect(await request.cookie("session")).toBe("plain-value");
            expect(await request.signedCookie("session")).toBe("signed-value");

            expect(resolver.resolveCalls).toHaveLength(1);
            expect(resolver.resolveSignedCalls).toHaveLength(1);
        });

        test("signedCookie() caches a failed verification as undefined — the second read does not re-invoke resolveSigned", async () =>
        {
            // The signed surface keeps its own negative cache: a cookie whose
            // MAC fails to verify resolves to undefined once, and the second
            // read is served from the cache rather than re-verifying. Mirrors
            // the plaintext negative-cache contract for the signed accessor.
            const resolver = new RecordingCookieResolver(
                new Map(),
                new Map([["session", undefined]])
            );
            const request = requestWithCookieHeader("session=payload.badsig", resolver);

            expect(await request.signedCookie("session")).toBeUndefined();
            expect(await request.signedCookie("session")).toBeUndefined();
            expect(resolver.resolveSignedCalls).toHaveLength(1);
        });

        test("distinct names are resolved and cached separately", async () =>
        {
            const resolver = new RecordingCookieResolver(
                new Map([["session", "S"], ["theme", "T"]])
            );
            const request = requestWithCookieHeader("session=s-raw; theme=t-raw", resolver);

            expect(await request.cookie("session")).toBe("S");
            expect(await request.cookie("theme")).toBe("T");
            expect(await request.cookie("session")).toBe("S");

            expect(resolver.resolveCalls).toEqual([
                { name: "session", rawValue: "s-raw" },
                { name: "theme", rawValue: "t-raw" },
            ]);
        });
    });

    describe("edge cases — header parsing hazards", () =>
    {
        test("duplicate cookie names resolve first-wins, matching the parser's CookieMap.get semantics", async () =>
        {
            // A client (or a misbehaving proxy) sending `a=1; a=2` produces two
            // pairs under the same name. CookieHeaderParser keeps the first, so
            // both the raw value seen by the resolver and the resolved value are
            // the first occurrence — never the second.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("dupe=first; dupe=second", resolver);

            expect(request.cookieCount()).toBe(1);
            expect(request.cookieNames()).toEqual(["dupe"]);
            expect(await request.cookie("dupe")).toBe("first");
            expect(resolver.resolveCalls).toEqual([{ name: "dupe", rawValue: "first" }]);
        });

        test("an empty Cookie header yields no cookies across every accessor", async () =>
        {
            const request = requestWithCookieHeader("");

            expect(request.cookieCount()).toBe(0);
            expect(request.cookieNames()).toEqual([]);
            expect(request.cookieBytes()).toBe(0);
            expect(request.hasCookie("anything")).toBe(false);
            expect(await request.cookie("anything")).toBeUndefined();
        });

        test("a cookie value containing '=' is preserved up to the first delimiter only", async () =>
        {
            // The first '=' separates name from value; any further '=' belong to
            // the value. `token=abc=def` therefore parses to value "abc=def",
            // which the resolver receives verbatim.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("token=abc=def", resolver);

            expect(request.cookieCount()).toBe(1);
            expect(await request.cookie("token")).toBe("abc=def");
            expect(resolver.resolveCalls).toEqual([{ name: "token", rawValue: "abc=def" }]);
        });

        test("a cookie name of '__proto__' is treated as ordinary data, never as prototype pollution", async () =>
        {
            // The parser stores cookies in a Map, so a `__proto__` name is a
            // plain key, not a prototype mutation. hasCookie and cookie() must
            // report it as the literal cookie the client sent.
            const resolver = new RecordingCookieResolver(
                new Map([["__proto__", "polluted?"]])
            );
            const request = requestWithCookieHeader("__proto__=polluted%3F", resolver);

            expect(request.hasCookie("__proto__")).toBe(true);
            expect(request.cookieNames()).toEqual(["__proto__"]);
            expect(await request.cookie("__proto__")).toBe("polluted?");
            // The accessors did not leak onto Object.prototype.
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });

        test("a percent-encoded multibyte value is URL-decoded before reaching the resolver", async () =>
        {
            // Inbound cookie values are URL-decoded by the parser, so the
            // resolver and cookie() see the decoded text, not the percent
            // escapes. "%F0%9F%98%80" is the 4-byte emoji 😀.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("greeting=%F0%9F%98%80", resolver);

            expect(await request.cookie("greeting")).toBe("😀");
            expect(resolver.resolveCalls).toEqual([{ name: "greeting", rawValue: "😀" }]);
        });

        test("a malformed pair with no '=' is dropped, leaving only the well-formed cookies", async () =>
        {
            // A `Cookie` header is best-effort: a bare token with no value is
            // silently dropped by the parser rather than throwing. `garbage`
            // here has no '=', so only `valid` survives — proving a broken pair
            // never poisons the rest of the header or reaches the resolver.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("garbage; valid=kept", resolver);

            expect(request.cookieNames()).toEqual(["valid"]);
            expect(request.cookieCount()).toBe(1);
            expect(request.hasCookie("garbage")).toBe(false);
            expect(await request.cookie("garbage")).toBeUndefined();
            expect(await request.cookie("valid")).toBe("kept");
            expect(resolver.resolveCalls).toEqual([{ name: "valid", rawValue: "kept" }]);
        });

        test("surrounding whitespace is trimmed from both the cookie name and its value", async () =>
        {
            // Browsers separate pairs with `; ` and the parser tolerates extra
            // spacing, trimming it from names and values alike. `  spaced = v `
            // is therefore the cookie `spaced` with value `v`, looked up by the
            // trimmed name — the resolver never sees the padding.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("  spaced = padded ; other=x", resolver);

            expect(request.cookieNames()).toEqual(["spaced", "other"]);
            expect(await request.cookie("spaced")).toBe("padded");
            expect(resolver.resolveCalls).toEqual([{ name: "spaced", rawValue: "padded" }]);
        });
    });

    describe("edge cases — the empty-string value (present but empty, not absent)", () =>
    {
        test("a cookie sent with an empty value (`name=`) is present and reads back as the empty string, never undefined", async () =>
        {
            // `name=` is a real, present cookie whose value is "". This is the
            // boundary the absence sentinel must not swallow: the empty string
            // is a usable value, distinct from `undefined` (absent). hasCookie
            // and cookieCount must count it; cookie() must return "".
            const request = requestWithCookieHeader("empty=; populated=value");

            expect(request.hasCookie("empty")).toBe(true);
            expect(request.cookieCount()).toBe(2);
            expect(request.cookieNames()).toEqual(["empty", "populated"]);
            expect(await request.cookie("empty")).toBe("");
        });

        test("an empty-value cookie is delegated to the resolver with an empty raw value — the absence short-circuit is `=== undefined`, not a falsy check", async () =>
        {
            // The guard in cookie() is `rawValue === undefined ? undefined :
            // resolve(...)`. An empty-string raw value is NOT undefined, so the
            // resolver IS consulted with "". A falsy check (`!rawValue`) would
            // wrongly short-circuit the empty cookie as absent — this case pins
            // that the strict `=== undefined` comparison is in force.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("empty=", resolver);

            expect(await request.cookie("empty")).toBe("");
            expect(resolver.resolveCalls).toEqual([{ name: "empty", rawValue: "" }]);
        });

        test("an empty-value resolution is cached — a repeated read of an empty cookie does not re-invoke the resolver", async () =>
        {
            // The "" answer is a cached value like any other (the cache is
            // seeded via `.has(name)`, so an empty string counts as cached).
            // Two reads, one resolver call.
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader("empty=", resolver);

            expect(await request.cookie("empty")).toBe("");
            expect(await request.cookie("empty")).toBe("");
            expect(resolver.resolveCalls).toHaveLength(1);
        });
    });

    describe("edge cases — name identity (case-sensitivity and inherited Object keys)", () =>
    {
        test("cookie names are case-sensitive — `Session` and `session` are two distinct cookies", async () =>
        {
            // The parser keys cookies by their exact bytes, so a header carrying
            // both casings produces two independent entries. A case-insensitive
            // lookup would collapse them or return the wrong value.
            const request = requestWithCookieHeader("Session=upper; session=lower");

            expect(request.cookieCount()).toBe(2);
            expect(request.cookieNames()).toEqual(["Session", "session"]);
            expect(await request.cookie("Session")).toBe("upper");
            expect(await request.cookie("session")).toBe("lower");
        });

        test("a cookie named `constructor` is treated as ordinary data and never mutates Object.prototype", async () =>
        {
            // `constructor` is the second classic prototype-pollution key after
            // `__proto__`. The Map-backed store treats it as a literal cookie
            // name, so it reads back as the sent value and leaves the prototype
            // chain untouched.
            const resolver = new RecordingCookieResolver(
                new Map([["constructor", "not-the-prototype"]])
            );
            const request = requestWithCookieHeader("constructor=hijack%3F", resolver);

            expect(request.hasCookie("constructor")).toBe(true);
            expect(request.cookieNames()).toEqual(["constructor"]);
            expect(await request.cookie("constructor")).toBe("not-the-prototype");
            // The Map store did not alias the real Object constructor.
            expect(({}).constructor).toBe(Object);
        });

        test("hasCookie() for an inherited Object key the client never sent reports false — the lookup is a Map, not a plain object", async () =>
        {
            // `toString` lives on Object.prototype, so a plain-object store would
            // answer truthily for `store["toString"]` even when no such cookie
            // was sent. A Map lookup correctly reports the cookie absent. This
            // pins that cookie storage does not walk the prototype chain.
            const request = requestWithCookieHeader("session=abc123");

            expect(request.hasCookie("toString")).toBe(false);
            expect(request.hasCookie("hasOwnProperty")).toBe(false);
            expect(await request.cookie("toString")).toBeUndefined();
        });
    });

    describe("edge cases — value magnitude", () =>
    {
        test("a very long cookie value is parsed and delegated to the resolver intact", async () =>
        {
            // Cookie values can be several kilobytes (e.g. a serialised session
            // payload). The parser and the delegation path must carry the whole
            // value through to the resolver without truncation.
            const longValue = "x".repeat(4096);
            const resolver = new RecordingCookieResolver();
            const request = requestWithCookieHeader(`payload=${longValue}`, resolver);

            expect(await request.cookie("payload")).toBe(longValue);
            expect(resolver.resolveCalls).toEqual([{ name: "payload", rawValue: longValue }]);
        });
    });
});
