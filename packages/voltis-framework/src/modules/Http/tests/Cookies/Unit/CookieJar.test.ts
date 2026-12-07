import { describe, expect, test } from "bun:test";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieJar } from "@voltis/modules/Http/Cookies/CookieJar";
import { CookieProtection } from "@voltis/modules/Http/Cookies/Enums/CookieProtection";
import { InvalidCookieAttributesError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookieNameError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieNameError";

/**
 * Unit tests for {@link CookieJar} — the per-request outbound cookie queue.
 *
 * The jar is last-write-wins keyed by a cookie's identity triple
 * (name + path + domain). These tests pin three things the docstring on the
 * class promises:
 *   - queued cookies are returned by `all()` and counted by `size`;
 *   - re-queuing the SAME identity overwrites (one entry, the latest wins);
 *   - cookies that share a name but differ in path or domain are distinct.
 * The identity-key tests also pin the exact, documented treatment of an
 * explicit `"/"` path versus an unset one, and that the JSON-triple key cannot
 * be tricked into a false collision by delimiter-like characters in a path.
 */
describe("CookieJar", () =>
{
    describe("queue() and all()", () =>
    {
        test("an empty jar reports size 0 and an empty all()", () =>
        {
            const jar = new CookieJar();

            expect(jar.size).toBe(0);
            expect(jar.all()).toEqual([]);
        });

        test("a single queued cookie is returned by all() and counted by size", () =>
        {
            const jar = new CookieJar();
            const session = Cookie.create("session", "token-abc");

            jar.queue(session);

            expect(jar.size).toBe(1);
            expect(jar.all()).toEqual([session]);
        });

        test("multiple cookies with distinct names all survive and size tracks them", () =>
        {
            const jar = new CookieJar();
            const session = Cookie.create("session", "token-abc");
            const consent = Cookie.create("consent", "accepted");
            const theme = Cookie.create("theme", "dark");

            jar.queue(session);
            jar.queue(consent);
            jar.queue(theme);

            expect(jar.size).toBe(3);
            expect(jar.all()).toEqual([session, consent, theme]);
        });

        test("all() returns the exact Cookie instances that were queued, not copies", () =>
        {
            // The jar stores references; the manager later reads `protection`
            // and `attributes` off the same object, so identity must survive.
            const jar = new CookieJar();
            const session = Cookie.create("session", "token-abc").signed().maxAge(3600);

            jar.queue(session);

            expect(jar.all()[0]).toBe(session);
        });
    });

    describe("last-write-wins for the same identity", () =>
    {
        test("re-queuing the same name with no path/domain overwrites, leaving one latest entry", () =>
        {
            // Two cookies that both leave path and domain unset share the same
            // identity (the key defaults both to ""), so the second replaces the
            // first rather than emitting two conflicting Set-Cookie headers.
            const jar = new CookieJar();
            const first = Cookie.create("session", "stale-value");
            const second = Cookie.create("session", "fresh-value");

            jar.queue(first);
            jar.queue(second);

            expect(jar.size).toBe(1);
            expect(jar.all()).toEqual([second]);
            expect(jar.all()[0]?.value).toBe("fresh-value");
        });

        test("re-queuing the same name with the same explicit path and domain overwrites", () =>
        {
            const jar = new CookieJar();
            const first = Cookie.create("session", "stale").path("/app").domain("app.test");
            const second = Cookie.create("session", "fresh").path("/app").domain("app.test");

            jar.queue(first);
            jar.queue(second);

            expect(jar.size).toBe(1);
            expect(jar.all()[0]?.value).toBe("fresh");
        });

        test("the latest write wins even after several overwrites of one identity", () =>
        {
            const jar = new CookieJar();

            jar.queue(Cookie.create("flash", "one"));
            jar.queue(Cookie.create("flash", "two"));
            jar.queue(Cookie.create("flash", "three"));

            expect(jar.size).toBe(1);
            expect(jar.all()[0]?.value).toBe("three");
        });

        test("a changed attribute on the same identity still overwrites — value AND attributes are the latest", () =>
        {
            // Differing protection/attributes do not create a new identity; only
            // name + path + domain do. So the second cookie wins wholesale.
            const jar = new CookieJar();
            const first = Cookie.create("session", "v1").plain();
            const second = Cookie.create("session", "v2").encrypted().maxAge(60);

            jar.queue(first);
            jar.queue(second);

            expect(jar.size).toBe(1);
            expect(jar.all()[0]).toBe(second);
        });
    });

    describe("same name, different scope — both survive", () =>
    {
        test("two cookies with the same name but different paths are distinct identities", () =>
        {
            const jar = new CookieJar();
            const rootScoped = Cookie.create("session", "root-token").path("/");
            const adminScoped = Cookie.create("session", "admin-token").path("/admin");

            jar.queue(rootScoped);
            jar.queue(adminScoped);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([rootScoped, adminScoped]);
        });

        test("two cookies with the same name but different domains are distinct identities", () =>
        {
            const jar = new CookieJar();
            const appDomain = Cookie.create("session", "app-token").domain("app.test");
            const apiDomain = Cookie.create("session", "api-token").domain("api.test");

            jar.queue(appDomain);
            jar.queue(apiDomain);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([appDomain, apiDomain]);
        });

        test("same name, same path, different domain are still distinct — every triple component counts", () =>
        {
            const jar = new CookieJar();
            const appDomain = Cookie.create("session", "a").path("/").domain("app.test");
            const apiDomain = Cookie.create("session", "b").path("/").domain("api.test");

            jar.queue(appDomain);
            jar.queue(apiDomain);

            expect(jar.size).toBe(2);
        });
    });

    describe("identity key: explicit '/' path versus an unset path", () =>
    {
        test("an explicit path of '/' does NOT collide with an unset path — the key defaults unset to '', not '/'", () =>
        {
            // The identityKey defaults an absent path to "" (the flush-time
            // default of "/" is resolved later, by the manager — not here), so
            // ["session","/",""] and ["session","",""] are different keys. Both
            // cookies therefore survive as distinct identities.
            const jar = new CookieJar();
            const explicitRoot = Cookie.create("session", "explicit").path("/");
            const unsetPath = Cookie.create("session", "unset");

            jar.queue(explicitRoot);
            jar.queue(unsetPath);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([explicitRoot, unsetPath]);
        });

        test("two cookies that both explicitly set path '/' DO collide and last-write-wins", () =>
        {
            const jar = new CookieJar();
            const first = Cookie.create("session", "stale").path("/");
            const second = Cookie.create("session", "fresh").path("/");

            jar.queue(first);
            jar.queue(second);

            expect(jar.size).toBe(1);
            expect(jar.all()[0]?.value).toBe("fresh");
        });
    });

    describe("identity key: the JSON triple resists false collisions", () =>
    {
        test("a path containing the key's delimiter-like characters cannot collide with a different triple", () =>
        {
            // Under a naive `name|path|domain` join, ("session", "/admin",
            // "app.test") and ("session", "/admin|app.test") would both produce
            // "session|/admin|app.test" and collide. JSON.stringify quotes each
            // segment, so the two stay distinct and both survive.
            const jar = new CookieJar();
            const withDomain = Cookie.create("session", "first").path("/admin").domain("app.test");
            const delimiterInPath = Cookie.create("session", "second").path("/admin|app.test");

            jar.queue(withDomain);
            jar.queue(delimiterInPath);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([withDomain, delimiterInPath]);
        });

        test("a path embedding JSON quote-and-comma syntax cannot forge another cookie's key", () =>
        {
            // The path `","` is the literal byte sequence JSON uses between
            // array elements. If the key were built by string concatenation
            // rather than a real JSON array, a crafted path could impersonate a
            // separate (name, path, domain) triple. It cannot here.
            const jar = new CookieJar();
            const plainTriple = Cookie.create("session", "first").path("a").domain("b");
            const injectionAttempt = Cookie.create("session", "second").path("a\",\"b");

            jar.queue(plainTriple);
            jar.queue(injectionAttempt);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([plainTriple, injectionAttempt]);
        });
    });

    describe("edge cases and type-domain hazards", () =>
    {
        test("a prototype-pollution path key ('__proto__') is treated as an ordinary identity, not a poisoned slot", () =>
        {
            // A Map (not a plain object) backs the jar, so "__proto__" as part of
            // the identity cannot corrupt the prototype chain and is a normal key.
            const jar = new CookieJar();
            const polluted = Cookie.create("session", "value").path("__proto__");

            jar.queue(polluted);

            expect(jar.size).toBe(1);
            expect(jar.all()[0]).toBe(polluted);
            // The jar's internal store was not poisoned: a normal cookie still
            // queues independently rather than landing on a polluted prototype.
            const ordinary = Cookie.create("other", "v");
            jar.queue(ordinary);
            expect(jar.size).toBe(2);
        });

        test("the cookie name '__proto__' forms its own identity and does not collide with a normal name", () =>
        {
            const jar = new CookieJar();
            const protoNamed = Cookie.create("__proto__", "v1");
            const normalNamed = Cookie.create("session", "v2");

            jar.queue(protoNamed);
            jar.queue(normalNamed);

            expect(jar.size).toBe(2);
            expect(jar.all()).toEqual([protoNamed, normalNamed]);
        });

        test("an empty-string value queues normally and counts toward size", () =>
        {
            const jar = new CookieJar();
            const emptyValue = Cookie.create("session", "");

            jar.queue(emptyValue);

            expect(jar.size).toBe(1);
            expect(jar.all()[0]?.value).toBe("");
        });

        test("a unicode path (emoji / surrogate pairs) forms a stable identity and overwrites itself", () =>
        {
            // "🍪" is a surrogate pair (length 2) — JSON.stringify handles it
            // byte-for-byte, so the same emoji path is the same identity.
            const jar = new CookieJar();
            const first = Cookie.create("session", "stale").path("/🍪");
            const second = Cookie.create("session", "fresh").path("/🍪");
            const different = Cookie.create("session", "other").path("/🎂");

            jar.queue(first);
            jar.queue(second);
            jar.queue(different);

            expect(jar.size).toBe(2);
            expect(jar.all().map((cookie) => cookie.value)).toEqual(["fresh", "other"]);
        });

        test("a very long path forms a distinct identity without truncation", () =>
        {
            // Two paths that share a 9_999-character prefix but differ only in
            // the final byte must remain distinct — a truncating or prefix-only
            // key would collapse them into one identity and lose a cookie.
            const jar = new CookieJar();
            const longPathA = "/" + "a".repeat(10_000);
            const longPathB = "/" + "a".repeat(9_999) + "b";

            jar.queue(Cookie.create("session", "ends-with-a").path(longPathA));
            jar.queue(Cookie.create("session", "ends-with-b").path(longPathB));

            expect(jar.size).toBe(2);
            expect(jar.all().map((cookie) => cookie.value)).toEqual(["ends-with-a", "ends-with-b"]);
        });

        test("a path differing only in unicode normalisation form is a distinct identity", () =>
        {
            // The same accented path written in two normalisation forms:
            // precomposed "é" (U+00E9) versus decomposed "e" + combining acute
            // (U+0065 U+0301). They render identically but are different byte
            // sequences. Built from code points so no editor can normalise them.
            // JSON.stringify keys on bytes, so the two must NOT collide — a
            // normalising key would silently lose one cookie.
            const precomposedPath = "/caf" + String.fromCodePoint(0x00e9);
            const decomposedPath = "/cafe" + String.fromCodePoint(0x0301);
            expect(precomposedPath).not.toBe(decomposedPath); // guard: genuinely distinct sequences

            const isolatedJar = new CookieJar();
            isolatedJar.queue(Cookie.create("session", "nfc").path(precomposedPath));
            isolatedJar.queue(Cookie.create("session", "nfd").path(decomposedPath));

            expect(isolatedJar.size).toBe(2);
            expect(isolatedJar.all().map((cookie) => cookie.value)).toEqual(["nfc", "nfd"]);
        });

        test("all() preserves first-insertion order even when an identity is later overwritten", () =>
        {
            // Map iteration is insertion-ordered, and overwriting an existing key
            // keeps its original slot. So `a` stays first even though its value
            // is refreshed after `b` was queued.
            const jar = new CookieJar();

            jar.queue(Cookie.create("a", "a1"));
            jar.queue(Cookie.create("b", "b1"));
            jar.queue(Cookie.create("a", "a2"));

            expect(jar.all().map((cookie) => cookie.name)).toEqual(["a", "b"]);
            expect(jar.all().map((cookie) => cookie.value)).toEqual(["a2", "b1"]);
        });
    });
});

/**
 * Unit tests for {@link Cookie} — the immutable value object the jar stores and
 * the serializer later turns into a `Set-Cookie` header. The jar's identity key
 * reads `name`, `attributes.path` and `attributes.domain` straight off this
 * object, so its construction-time validation and immutability are part of the
 * cookie-system contract under test here:
 *   - `Cookie.create` rejects a name that is not an RFC 7230 / 6265 token
 *     (`InvalidCookieNameError`), eagerly and at the call site;
 *   - `maxAge` rejects anything that is not a non-negative safe integer
 *     (`InvalidCookieAttributesError`);
 *   - every builder returns a NEW instance and never mutates the receiver;
 *   - unset attributes stay absent (present-only), and the default protection
 *     mode is `Auto`.
 */
describe("Cookie", () =>
{
    describe("create() — name validation (RFC 6265 token)", () =>
    {
        test("a plain alphanumeric name is accepted and exposed verbatim", () =>
        {
            const cookie = Cookie.create("session", "token-abc");

            expect(cookie.name).toBe("session");
            expect(cookie.value).toBe("token-abc");
        });

        test("the full RFC 7230 token punctuation set is accepted", () =>
        {
            // The grammar permits these separators-that-are-not-separators; a
            // regex that over-rejected would wrongly throw on a legal name.
            const tokenName = "!#$%&'*+-.^_`|~0123456789AZaz";
            const cookie = Cookie.create(tokenName, "v");

            expect(cookie.name).toBe(tokenName);
        });

        test("an empty name is rejected — the rejection is InvalidCookieNameError, not a generic throw", () =>
        {
            // The empty string fails the one-or-more-token-chars requirement;
            // pin the specific error class and a message phrase only the name
            // validator emits so a future maxAge/attribute error cannot pass
            // this test by accident.
            expect(() => Cookie.create("", "v")).toThrow(InvalidCookieNameError);

            try
            {
                Cookie.create("", "v");
                throw new Error("unreachable — Cookie.create should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieNameError);
                expect((caught as InvalidCookieNameError).cookieName).toBe("");
                expect((caught as InvalidCookieNameError).code).toBe("invalid-cookie-name");
                expect((caught as Error).message).toContain("must be a non-empty RFC 6265 token");
            }
        });

        test("a name containing a separator character (';') is rejected as InvalidCookieNameError", () =>
        {
            // ';' is the Set-Cookie attribute delimiter — allowing it would let a
            // crafted name inject extra attributes into the header.
            try
            {
                Cookie.create("a;b", "v");
                throw new Error("unreachable — Cookie.create should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieNameError);
                expect((caught as InvalidCookieNameError).cookieName).toBe("a;b");
                expect((caught as Error).message).toContain("Invalid cookie name 'a;b'");
            }
        });

        test("a name containing whitespace is rejected as InvalidCookieNameError", () =>
        {
            expect(() => Cookie.create("a b", "v")).toThrow(InvalidCookieNameError);
        });

        test("a name containing '=' is rejected as InvalidCookieNameError", () =>
        {
            // '=' separates name from value on the wire; it cannot appear in a name.
            expect(() => Cookie.create("a=b", "v")).toThrow(InvalidCookieNameError);
        });

        test("a name containing ',' is rejected as InvalidCookieNameError", () =>
        {
            // ',' is why the jar's delimiter-injection probes use the path field,
            // not the name — the name charset forbids it outright.
            expect(() => Cookie.create("a,b", "v")).toThrow(InvalidCookieNameError);
        });

        test("a name containing a double-quote is rejected as InvalidCookieNameError", () =>
        {
            expect(() => Cookie.create("a\"b", "v")).toThrow(InvalidCookieNameError);
        });

        test("a unicode/emoji name (outside the ASCII token set) is rejected as InvalidCookieNameError", () =>
        {
            // "🍪" is a surrogate pair and well outside the RFC token charset.
            expect(() => Cookie.create("🍪", "v")).toThrow(InvalidCookieNameError);
        });

        test("'__proto__' is a valid RFC token name and is accepted, not treated as special", () =>
        {
            // Underscore is a legal token char, so "__proto__" is an ordinary
            // name to the validator — there is no prototype-pollution short-circuit.
            const cookie = Cookie.create("__proto__", "v");

            expect(cookie.name).toBe("__proto__");
        });
    });

    describe("maxAge() — non-negative integer validation", () =>
    {
        test("a positive integer is stored on the returned cookie", () =>
        {
            const cookie = Cookie.create("session", "v").maxAge(3600);

            expect(cookie.attributes.maxAge).toBe(3600);
        });

        test("zero is accepted (it is the immediate-expiry value)", () =>
        {
            const cookie = Cookie.create("session", "v").maxAge(0);

            expect(cookie.attributes.maxAge).toBe(0);
        });

        test("a negative value is rejected — InvalidCookieAttributesError naming the bound and the offending value", () =>
        {
            // Pin the bounds path specifically: assert the class, the message
            // phrase unique to the maxAge check, and that the offending number is
            // echoed back — so a future name-validation change cannot satisfy this
            // test for the wrong reason.
            try
            {
                Cookie.create("session", "v").maxAge(-1);
                throw new Error("unreachable — maxAge(-1) should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieAttributesError);
                expect((caught as InvalidCookieAttributesError).cookieName).toBe("session");
                expect((caught as InvalidCookieAttributesError).code).toBe("invalid-cookie-attributes");
                expect((caught as Error).message).toContain("maxAge must be a non-negative integer number of seconds");
                expect((caught as Error).message).toContain("received -1");
            }
        });

        test("a fractional value is rejected as InvalidCookieAttributesError (Number.isInteger gate)", () =>
        {
            try
            {
                Cookie.create("session", "v").maxAge(1.5);
                throw new Error("unreachable — maxAge(1.5) should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieAttributesError);
                expect((caught as Error).message).toContain("received 1.5");
            }
        });

        test("NaN is rejected as InvalidCookieAttributesError", () =>
        {
            // NaN is neither an integer nor >= 0, so it must trip the guard rather
            // than slip through and reach the wire as "Max-Age=NaN".
            try
            {
                Cookie.create("session", "v").maxAge(Number.NaN);
                throw new Error("unreachable — maxAge(NaN) should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieAttributesError);
                expect((caught as Error).message).toContain("received NaN");
            }
        });

        test("Infinity is rejected as InvalidCookieAttributesError", () =>
        {
            try
            {
                Cookie.create("session", "v").maxAge(Number.POSITIVE_INFINITY);
                throw new Error("unreachable — maxAge(Infinity) should have thrown");
            }
            catch (caught)
            {
                expect(caught).toBeInstanceOf(InvalidCookieAttributesError);
                expect((caught as Error).message).toContain("received Infinity");
            }
        });
    });

    describe("immutability — every builder returns a new instance", () =>
    {
        test("path() returns a new cookie and leaves the receiver's attributes untouched", () =>
        {
            const base = Cookie.create("session", "v");
            const scoped = base.path("/admin");

            expect(scoped).not.toBe(base);
            expect(base.attributes.path).toBeUndefined();
            expect(scoped.attributes.path).toBe("/admin");
        });

        test("chained builders never mutate an earlier instance in the chain", () =>
        {
            const original = Cookie.create("session", "v");
            const built = original.path("/app").domain("app.test").maxAge(60).signed();

            // The original is still pristine; only the final instance carries the
            // accumulated attributes and protection.
            expect(original.attributes).toEqual({});
            expect(original.protection).toBe(CookieProtection.Auto);
            expect(built.attributes.path).toBe("/app");
            expect(built.attributes.domain).toBe("app.test");
            expect(built.attributes.maxAge).toBe(60);
            expect(built.protection).toBe(CookieProtection.Signed);
        });

        test("a protection builder returns a new instance and does not flip the receiver's mode", () =>
        {
            const auto = Cookie.create("session", "v");
            const encrypted = auto.encrypted();

            expect(encrypted).not.toBe(auto);
            expect(auto.protection).toBe(CookieProtection.Auto);
            expect(encrypted.protection).toBe(CookieProtection.Encrypted);
        });
    });

    describe("defaults and present-only attributes", () =>
    {
        test("a freshly created cookie has no attributes set and protection mode Auto", () =>
        {
            const cookie = Cookie.create("session", "v");

            expect(cookie.attributes).toEqual({});
            expect(cookie.protection).toBe(CookieProtection.Auto);
        });

        test("only explicitly-set attributes are present — unset ones stay absent, not defaulted", () =>
        {
            // The value object stores present-only; flush-time policy fills the
            // rest. So setting just the path must not materialise secure/httpOnly.
            const cookie = Cookie.create("session", "v").path("/");

            expect(cookie.attributes.path).toBe("/");
            expect(cookie.attributes.secure).toBeUndefined();
            expect(cookie.attributes.httpOnly).toBeUndefined();
            expect(cookie.attributes.domain).toBeUndefined();
            expect(cookie.attributes.maxAge).toBeUndefined();
        });

        test("secure(false) stores the explicit false rather than leaving the attribute unset", () =>
        {
            // An explicit `false` is meaningfully different from "unset": it forces
            // Secure off even when the policy default would switch it on, so the
            // attribute must be present with value false, not absent.
            const cookie = Cookie.create("session", "v").secure(false);

            expect(cookie.attributes.secure).toBe(false);
        });

        test("an empty-string value is preserved verbatim", () =>
        {
            const cookie = Cookie.create("session", "");

            expect(cookie.value).toBe("");
        });
    });
});
