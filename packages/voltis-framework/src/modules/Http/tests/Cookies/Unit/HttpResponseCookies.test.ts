import { describe, expect, test } from "bun:test";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import { CookieProtection } from "#voltis/modules/Http/Cookies/Enums/CookieProtection";
import { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { InvalidCookieNameError } from "#voltis/modules/Http/Cookies/Errors/InvalidCookieNameError";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";

// Unit coverage for HttpResponse's cookie surface — the pure queue behaviour
// only (cookie / expireCookie / queuedCookies / hasQueuedCookies / reset). No encryption, signing,
// or Set-Cookie serialisation is exercised here: those belong to the
// CookieManager / serializer suites. The contract under test is purely "what
// ends up in the response's queue, in what order, with which attributes".
describe("HttpResponse cookie queue", () =>
{
    describe("cookie(name, value) — the simple overload", () =>
    {
        test("queues a cookie reachable via queuedCookies() carrying the given name and value", () =>
        {
            const response = new HttpResponse();

            response.cookie("session", "abc123");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.name).toBe("session");
            expect(queued[0]!.value).toBe("abc123");
        });

        test("queues the cookie in Auto protection mode so the flush-time policy decides encryption", () =>
        {
            // The simple overload delegates to Cookie.create, whose default mode
            // is Auto. Pinning Auto here documents that response.cookie("k", "v")
            // is the secure-by-default path — encrypted unless the name is
            // excepted in config — rather than silently writing plaintext.
            const response = new HttpResponse();

            response.cookie("session", "abc123");

            expect(response.queuedCookies()[0]!.protection).toBe(CookieProtection.Auto);
        });

        test("leaves all attributes unset so they resolve to the secure-by-default policy at flush", () =>
        {
            // The value object stores only explicitly-set attributes; an empty
            // attribute bag means "resolve every default at flush". A regression
            // that eagerly stamped, say, path or sameSite onto the simple overload
            // would leak a hardcoded default past the policy layer.
            const response = new HttpResponse();

            response.cookie("session", "abc123");

            expect(response.queuedCookies()[0]!.attributes).toEqual({});
        });

        test("returns `this` so it can chain after a body setter inside a handler", () =>
        {
            const response = new HttpResponse();

            expect(response.json({ ok: true }).cookie("session", "abc123")).toBe(response);
        });

        test("queues an empty-string value verbatim rather than coercing it away", () =>
        {
            // An empty value is a legitimate cookie ("name=") — it must survive as
            // "" in the queue, not be dropped or replaced with a placeholder.
            const response = new HttpResponse();

            response.cookie("flag", "");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.value).toBe("");
        });

        test("preserves a unicode / emoji value byte-for-byte in the queued cookie", () =>
        {
            // The value object does no encoding of its own; a value containing a
            // surrogate-pair emoji must round-trip unchanged through the queue.
            // Any encoding happens later at serialisation, never here.
            const response = new HttpResponse();
            const emojiValue = "🙂-café";

            response.cookie("greeting", emojiValue);

            expect(response.queuedCookies()[0]!.value).toBe(emojiValue);
        });

        test("queues a value containing cookie separator characters verbatim — only the NAME is token-validated", () =>
        {
            // Cookie.create validates the name against the RFC 6265 token grammar
            // but leaves the VALUE untouched; ";", "=", and "," are perfectly legal
            // in the queued value object (percent-encoding, if any, is a
            // serialisation-time concern). A regression that started rejecting or
            // mangling separator-bearing values here would corrupt legitimate
            // payloads such as a base64 token ending in "=".
            const response = new HttpResponse();
            const separatorValue = "has;semi=and,comma";

            response.cookie("payload", separatorValue);

            expect(response.queuedCookies()[0]!.value).toBe(separatorValue);
        });

        test("retains a very long value without truncation", () =>
        {
            // The value object imposes no length cap of its own (browsers enforce
            // their own ~4KB limit at a different layer). A 10,000-character value
            // must survive the queue intact rather than being silently clipped.
            const response = new HttpResponse();
            const longValue = "x".repeat(10_000);

            response.cookie("blob", longValue);

            expect(response.queuedCookies()[0]!.value).toBe(longValue);
            expect(response.queuedCookies()[0]!.value.length).toBe(10_000);
        });

        test("treats a name differing only in letter case as a distinct cookie identity", () =>
        {
            // The identity triple compares names verbatim — "Session" and "session"
            // are different keys, so both survive. RFC 6265 cookie names are
            // case-sensitive, so collapsing them would silently drop one.
            const response = new HttpResponse();

            response.cookie("Session", "upper");
            response.cookie("session", "lower");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.value)).toEqual(["upper", "lower"]);
        });
    });

    describe("cookie(Cookie) — the builder overload", () =>
    {
        test("queues the pre-built Cookie instance itself, not a copy", () =>
        {
            // The builder overload must queue exactly the object handed in, so the
            // protection mode and attributes the caller composed survive intact.
            const built = Cookie.create("consent", "accepted");
            const response = new HttpResponse();

            response.cookie(built);

            expect(response.queuedCookies()[0]).toBe(built);
        });

        test("retains the builder's protection mode and attributes through the queue", () =>
        {
            // A signed cookie with explicit sameSite/path/maxAge must reach the
            // queue with every one of those decisions intact — the queue is a
            // pass-through, not a normaliser.
            const built = Cookie.create("consent", "accepted")
                .signed()
                .sameSite(CookieSameSite.Lax)
                .path("/admin")
                .maxAge(3600);
            const response = new HttpResponse();

            response.cookie(built);

            const queued = response.queuedCookies()[0]!;
            expect(queued.protection).toBe(CookieProtection.Signed);
            expect(queued.attributes.sameSite).toBe(CookieSameSite.Lax);
            expect(queued.attributes.path).toBe("/admin");
            expect(queued.attributes.maxAge).toBe(3600);
        });

        test("returns `this` so the builder overload chains like the simple one", () =>
        {
            const response = new HttpResponse();

            expect(response.cookie(Cookie.create("a", "1"))).toBe(response);
        });
    });

    describe("queue identity and last-write-wins", () =>
    {
        test("re-queuing the same name with no path/domain overwrites the earlier value", () =>
        {
            // Identity is name + path + domain; two cookies that both leave path
            // and domain unset share an identity, so the second wins and only one
            // Set-Cookie is ever emitted for that identity.
            const response = new HttpResponse();

            response.cookie("session", "first");
            response.cookie("session", "second");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.value).toBe("second");
        });

        test("the builder overload also overwrites a prior simple-overload entry of the same identity", () =>
        {
            // Last-write-wins is keyed on identity, not on which overload queued
            // the cookie — a builder cookie replacing a simple one of the same
            // name/path/domain collapses to a single queued entry.
            const response = new HttpResponse();

            response.cookie("session", "plain-first");
            response.cookie(Cookie.create("session", "built-second").signed());

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.value).toBe("built-second");
            expect(queued[0]!.protection).toBe(CookieProtection.Signed);
        });

        test("two cookies sharing a name but differing in path are distinct and both survive", () =>
        {
            // The identity triple includes path, so /admin and /app variants of
            // one name are different cookies — the browser stores both, and so
            // must the queue.
            const response = new HttpResponse();

            response.cookie(Cookie.create("session", "admin-scope").path("/admin"));
            response.cookie(Cookie.create("session", "app-scope").path("/app"));

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.value)).toEqual(["admin-scope", "app-scope"]);
        });

        test("two cookies sharing a name and path but differing in domain are distinct and both survive", () =>
        {
            // Domain is the third identity segment; same name + same path under
            // two domains are two separate cookies.
            const response = new HttpResponse();

            response.cookie(Cookie.create("session", "primary").domain("example.com"));
            response.cookie(Cookie.create("session", "subsite").domain("app.example.com"));

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.value)).toEqual(["primary", "subsite"]);
        });

        test("queuedCookies() reports cookies of distinct identity in insertion order", () =>
        {
            const response = new HttpResponse();

            response.cookie("first", "1");
            response.cookie("second", "2");
            response.cookie("third", "3");

            expect(response.queuedCookies().map((cookie) => cookie.name))
                .toEqual(["first", "second", "third"]);
        });

        test("queuedCookies() is empty on a freshly constructed response", () =>
        {
            expect(new HttpResponse().queuedCookies()).toEqual([]);
        });

        test("overwriting a cookie keeps its original insertion position rather than moving it to the end", () =>
        {
            // The jar is backed by a Map, whose set() on an existing key updates the
            // value in place and preserves iteration order. Re-queuing the first of
            // three cookies must leave it first — a regression that re-inserted it
            // would reorder Set-Cookie emission, which callers should be able to rely
            // on being stable.
            const response = new HttpResponse();

            response.cookie("a", "1");
            response.cookie("b", "2");
            response.cookie("a", "3");

            expect(response.queuedCookies().map((cookie) => `${cookie.name}=${cookie.value}`))
                .toEqual(["a=3", "b=2"]);
        });

        test("a prototype-pollution name in one cookie does not collide with a differently-named cookie", () =>
        {
            // The identity key is a JSON-stringified triple, so a name like
            // "__proto__" is just a string segment — it cannot collapse onto, or
            // be shadowed by, an ordinary cookie's identity. Both must survive as
            // independent queue entries.
            const response = new HttpResponse();

            response.cookie("__proto__", "polluted");
            response.cookie("session", "safe");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.name)).toEqual(["__proto__", "session"]);
        });

        test("a 'constructor'-named cookie is stored as data, never invoked as a prototype member", () =>
        {
            // "constructor" is a valid RFC 6265 token, so it is a legitimate cookie
            // name. Because the jar keys on a JSON triple (not bare object property
            // access), the name is inert data: it must coexist with an ordinary
            // cookie and round-trip its value, with no Map-prototype interference.
            const response = new HttpResponse();

            response.cookie("constructor", "polluted");
            response.cookie("session", "safe");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.name)).toEqual(["constructor", "session"]);
            expect(queued[0]!.value).toBe("polluted");
        });
    });

    describe("expireCookie(name)", () =>
    {
        test("queues a plain, empty-valued cookie carrying the given name", () =>
        {
            // Deletion is expressed as a plain (never encrypted) empty cookie. The
            // value must be "" and the protection Plain so no crypto layer touches
            // a delete instruction.
            const response = new HttpResponse();

            response.expireCookie("session");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.name).toBe("session");
            expect(queued[0]!.value).toBe("");
            expect(queued[0]!.protection).toBe(CookieProtection.Plain);
        });

        test("sets Max-Age to 0 so the browser drops the cookie immediately", () =>
        {
            // Max-Age=0 is the deletion signal. Pinning the exact 0 guards against
            // a regression to a non-zero or unset lifetime, which would fail to
            // expire the cookie at all.
            const response = new HttpResponse();

            response.expireCookie("session");

            expect(response.queuedCookies()[0]!.attributes.maxAge).toBe(0);
        });

        test("leaves path and domain unset when no options are given, targeting the default scope", () =>
        {
            // With no options the deletion targets a cookie set with the default
            // scope (host-only, Path=/ resolved at flush). The value object must
            // carry neither path nor domain so those defaults apply.
            const response = new HttpResponse();

            response.expireCookie("session");

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.path).toBeUndefined();
            expect(attributes.domain).toBeUndefined();
        });

        test("applies the domain and path options to the queued cookie when supplied", () =>
        {
            // To delete a scoped cookie the browser holds, domain + path MUST match
            // the ones it was set with; expireCookie threads both onto the queued
            // value object so the eventual Set-Cookie matches.
            const response = new HttpResponse();

            response.expireCookie("session", { domain: "example.com", path: "/admin" });

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.domain).toBe("example.com");
            expect(attributes.path).toBe("/admin");
            expect(attributes.maxAge).toBe(0);
        });

        test("applies only the path option when domain is omitted", () =>
        {
            const response = new HttpResponse();

            response.expireCookie("session", { path: "/admin" });

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.path).toBe("/admin");
            expect(attributes.domain).toBeUndefined();
        });

        test("applies only the domain option when path is omitted", () =>
        {
            const response = new HttpResponse();

            response.expireCookie("session", { domain: "example.com" });

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.domain).toBe("example.com");
            expect(attributes.path).toBeUndefined();
        });

        test("forces Secure on a __Secure- prefixed name so the deletion is browser-honoured", () =>
        {
            // A __Secure- cookie can only be deleted by a Set-Cookie that also
            // carries Secure — the browser rejects a non-compliant one outright,
            // silently leaving the cookie in place. expireCookie forces it.
            const response = new HttpResponse();

            response.expireCookie("__Secure-session");

            expect(response.queuedCookies()[0]!.attributes.secure).toBe(true);
        });

        test("forces Secure and Path=/ (and leaves Domain unset) on a __Host- prefixed name", () =>
        {
            // __Host- requires Secure + Path=/ + no Domain. The deletion must
            // reproduce that exact scope or the browser rejects it (and so never
            // deletes), so expireCookie forces it rather than leaving it to policy.
            const response = new HttpResponse();

            response.expireCookie("__Host-session");

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.secure).toBe(true);
            expect(attributes.path).toBe("/");
            expect(attributes.domain).toBeUndefined();
        });

        test("ignores caller path / domain options for a __Host- name — its scope is fixed", () =>
        {
            // A __Host- cookie is always Path=/ and host-only; a caller-supplied
            // path or domain cannot apply (such a cookie could never have existed),
            // so the options are deliberately ignored rather than threaded into an
            // invalid Set-Cookie the browser would reject.
            const response = new HttpResponse();

            response.expireCookie("__Host-session", { path: "/admin", domain: "example.com" });

            const attributes = response.queuedCookies()[0]!.attributes;
            expect(attributes.path).toBe("/");
            expect(attributes.domain).toBeUndefined();
        });

        test("does NOT force Secure on a non-prefixed name — the forcing is scoped to prefixes", () =>
        {
            // Boundary guard: a plain name must stay deletable over plain HTTP
            // (dev), so Secure is left to flush-time policy (unset on the value
            // object here) rather than forced on.
            const response = new HttpResponse();

            response.expireCookie("session");

            expect(response.queuedCookies()[0]!.attributes.secure).toBeUndefined();
        });

        test("returns `this` for fluent chaining", () =>
        {
            const response = new HttpResponse();

            expect(response.expireCookie("session")).toBe(response);
        });

        test("an expiry for a scoped cookie does not collide with an unscoped cookie of the same name", () =>
        {
            // expireCookie with a path is a distinct identity from a default-scope
            // cookie of the same name, so both occupy the queue — deleting the
            // /admin variant must not silently evict the host-only one.
            const response = new HttpResponse();

            response.cookie("session", "live");
            response.expireCookie("session", { path: "/admin" });

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
        });

        test("a default-scope expiry overwrites a default-scope set of the same name (last-write-wins)", () =>
        {
            // Setting then expiring the same default-scope cookie within one request
            // collapses to a single queue entry — the expiry — because they share
            // identity. The net effect on the wire is a deletion, not a set.
            const response = new HttpResponse();

            response.cookie("session", "live");
            response.expireCookie("session");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.value).toBe("");
            expect(queued[0]!.attributes.maxAge).toBe(0);
            expect(queued[0]!.protection).toBe(CookieProtection.Plain);
        });

        test("a scoped expiry overwrites a scoped set sharing the same name, path, and domain", () =>
        {
            // Identity is the full name + path + domain triple, so an expiry whose
            // scope exactly matches a prior set collapses onto it — exactly the case
            // where the handler set a scoped cookie then decided to delete it. The
            // surviving entry must be the deletion (empty value, Max-Age 0).
            const response = new HttpResponse();

            response.cookie(Cookie.create("session", "live").path("/admin").domain("example.com"));
            response.expireCookie("session", { path: "/admin", domain: "example.com" });

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.value).toBe("");
            expect(queued[0]!.attributes.maxAge).toBe(0);
            expect(queued[0]!.attributes.path).toBe("/admin");
            expect(queued[0]!.attributes.domain).toBe("example.com");
        });

        test("two expiries of one name under different paths are distinct deletions and both survive", () =>
        {
            // Deleting the same name under two different paths requires two separate
            // Set-Cookie headers — the browser tracks them as different cookies. The
            // queue must therefore hold both, not collapse them.
            const response = new HttpResponse();

            response.expireCookie("session", { path: "/admin" });
            response.expireCookie("session", { path: "/app" });

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(2);
            expect(queued.map((cookie) => cookie.attributes.path)).toEqual(["/admin", "/app"]);
        });
    });

    describe("reset() discards the cookie queue", () =>
    {
        test("leaves queuedCookies() empty after a reset — the errored-request contract", () =>
        {
            // reset() runs on the error path so partial handler state never leaks
            // onto the error response. Cookies the handler queued before throwing
            // are part of that state: an errored request must emit none of them.
            const response = new HttpResponse();
            response.cookie("session", "abc123").cookie(Cookie.create("consent", "accepted").signed());

            expect(response.queuedCookies()).toHaveLength(2);

            response.reset();

            expect(response.queuedCookies()).toEqual([]);
        });

        test("still clears status, headers, and body alongside the cookie queue", () =>
        {
            // The cookie discard is additive to reset()'s existing job — status,
            // headers, and body must all return to constructor defaults too, or the
            // method's purpose of scrubbing partial handler state is incomplete.
            const response = new HttpResponse();
            response
                .json({ partial: "state" }, HttpStatus.CREATED)
                .setHeader("X-Custom", "leftover")
                .cookie("session", "abc123");

            response.reset();

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).toBeNull();
            expect(response.headers.get("X-Custom")).toBeNull();
            expect(response.headers.get("Content-Type")).toBeNull();
            expect(response.queuedCookies()).toEqual([]);
        });

        test("a cookie queued after reset is retained — the discard does not disable the jar", () =>
        {
            // reset() swaps in a fresh jar rather than permanently severing the
            // queue, so a handler (or the error renderer) can queue a cookie on the
            // post-reset response and have it stick.
            const response = new HttpResponse();
            response.cookie("session", "before-reset");

            response.reset();
            response.cookie("flash", "after-reset");

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.name).toBe("flash");
        });

        test("returns `this` for fluent chaining", () =>
        {
            const response = new HttpResponse();

            expect(response.cookie("session", "abc123").reset()).toBe(response);
        });
    });

    describe("hasQueuedCookies() — whether the kernel has any cookie to flush", () =>
    {
        // The kernel skips the cookie flush when this is false, so a false
        // answer on a response with a queued cookie would drop that cookie.
        test("is false on a new response, which has nothing to write", () =>
        {
            expect(new HttpResponse().hasQueuedCookies()).toBe(false);
        });

        test("is true once a cookie is queued, and once an expiring cookie is queued", () =>
        {
            const withCookie = new HttpResponse().cookie("theme", "dark");
            const withExpiry = new HttpResponse().expireCookie("theme");

            expect(withCookie.hasQueuedCookies()).toBe(true);
            expect(withExpiry.hasQueuedCookies()).toBe(true);
        });

        test("is false again after reset() discards the queue", () =>
        {
            const response = new HttpResponse().cookie("theme", "dark");

            response.reset();

            expect(response.hasQueuedCookies()).toBe(false);
            expect(response.queuedCookies()).toHaveLength(0);
        });
    });

    describe("invalid input rejection", () =>
    {
        test("cookie(name, value) rejects a name containing an illegal separator via Cookie.create", () =>
        {
            // The simple overload routes through Cookie.create, so a name with a
            // separator (";" is forbidden) must fail eagerly at the call site
            // rather than queuing a cookie the browser would silently reject.
            const response = new HttpResponse();

            expect(() => response.cookie("bad;name", "value")).toThrow(InvalidCookieNameError);
        });

        test("the rejection comes from the name-token validator and names the offending name", () =>
        {
            // Pin the failure path: the error must be the cookie-name validator
            // (not some other throw), and its message must name the rejected
            // token and the RFC 6265 token rule so the diagnostic stays useful.
            const response = new HttpResponse();

            expect(() => response.cookie("bad;name", "value")).toThrow("bad;name");
            expect(() => response.cookie("bad;name", "value")).toThrow("RFC 6265 token");
        });

        test("a rejected name leaves the queue untouched — nothing is queued before the throw", () =>
        {
            // The throw happens inside Cookie.create, before cookieJar.queue is
            // reached, so an invalid name must not partially mutate the queue.
            const response = new HttpResponse();
            response.cookie("good", "value");

            expect(() => response.cookie("bad name", "value")).toThrow(InvalidCookieNameError);

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.name).toBe("good");
        });

        test("rejects each RFC 6265 separator and whitespace character through the name validator", () =>
        {
            // The name grammar forbids the separator set and all whitespace /
            // control characters. Each must fail with InvalidCookieNameError whose
            // message names the offending token — pinning that the name-token
            // validator (not some later attribute or queue path) is what fired.
            const illegalNames = [
                "a,b",   // comma
                "a=b",   // equals
                "a;b",   // semicolon
                "a b",   // space
                "a\tb",  // tab
                "a\nb",  // newline
                "a(b",   // open paren
                "a/b",   // slash
            ];

            for (const illegalName of illegalNames)
            {
                const response = new HttpResponse();
                let captured: unknown;

                try
                {
                    response.cookie(illegalName, "value");
                }
                catch (error)
                {
                    captured = error;
                }

                expect(captured).toBeInstanceOf(InvalidCookieNameError);
                expect((captured as InvalidCookieNameError).message).toContain(illegalName);
                expect((captured as InvalidCookieNameError).message).toContain("RFC 6265 token");
                expect((captured as InvalidCookieNameError).cookieName).toBe(illegalName);
            }
        });

        test("rejects a non-ASCII (emoji) cookie name because it falls outside the token charset", () =>
        {
            // The token grammar is ASCII-only; a surrogate-pair emoji is not a legal
            // token character, so the name validator must reject it rather than
            // emitting a Set-Cookie the browser would drop.
            const response = new HttpResponse();
            let captured: unknown;

            try
            {
                response.cookie("session🙂", "value");
            }
            catch (error)
            {
                captured = error;
            }

            expect(captured).toBeInstanceOf(InvalidCookieNameError);
            expect((captured as InvalidCookieNameError).message).toContain("session🙂");
            expect((captured as InvalidCookieNameError).message).toContain("RFC 6265 token");
        });

        test("expireCookie rejects an empty name through the same name-token validator", () =>
        {
            // expireCookie also builds via Cookie.create, so an empty name (not a
            // valid RFC 6265 token) is rejected the same way a set is — pinned to the
            // name validator via instanceof and the empty-name diagnostic, not just
            // "something threw".
            const response = new HttpResponse();
            let captured: unknown;

            try
            {
                response.expireCookie("");
            }
            catch (error)
            {
                captured = error;
            }

            expect(captured).toBeInstanceOf(InvalidCookieNameError);
            expect((captured as InvalidCookieNameError).message).toContain("non-empty RFC 6265 token");
            expect((captured as InvalidCookieNameError).cookieName).toBe("");
        });

        test("a rejected expireCookie name leaves an already-queued cookie untouched", () =>
        {
            // The throw fires inside Cookie.create before cookieJar.queue is reached,
            // so a bad expiry name must not evict or corrupt a cookie already queued.
            const response = new HttpResponse();
            response.cookie("good", "value");

            expect(() => response.expireCookie("bad;name")).toThrow(InvalidCookieNameError);

            const queued = response.queuedCookies();
            expect(queued).toHaveLength(1);
            expect(queued[0]!.name).toBe("good");
        });
    });
});
