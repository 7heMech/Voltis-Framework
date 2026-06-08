import { describe, expect, test } from "bun:test";

import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { RequestUrl } from "@voltis/modules/Http/RequestUrl";
import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";

// Direct-connection RequestUrl (no proxy): scheme/host/port come from the
// request URL, which is what we want for the path / query / segment cases.
function urlFor(rawUrl: string): RequestUrl
{
    return HttpRequest.fromBunRequest(new Request(rawUrl)).url;
}

describe("RequestUrl", () => {
    describe("segments() — positional fidelity", () => {
        test("splits the path, stripping only the single leading-slash artefact", () => {
            expect(urlFor("https://voltis.test/").segments()).toEqual([]);
            expect(urlFor("https://voltis.test/foo").segments()).toEqual(["foo"]);
            expect(urlFor("https://voltis.test/foo/bar").segments()).toEqual(["foo", "bar"]);
        });

        test("preserves internal and trailing empty segments", () => {
            expect(urlFor("https://voltis.test/foo//bar").segments()).toEqual(["foo", "", "bar"]);
            expect(urlFor("https://voltis.test/foo/bar/").segments()).toEqual(["foo", "bar", ""]);
            expect(urlFor("https://voltis.test//foo").segments()).toEqual(["", "foo"]);
        });

        test("is frozen and identity-stable across calls", () => {
            const url = urlFor("https://voltis.test/foo/bar");

            expect(Object.isFrozen(url.segments())).toBe(true);
            expect(url.segments()).toBe(url.segments());
        });
    });

    describe("segment(index, fallback?) — 0-indexed", () => {
        test("returns the segment at a 0-based index", () => {
            const url = urlFor("https://voltis.test/foo/bar");

            expect(url.segment(0)).toBe("foo");
            expect(url.segment(1)).toBe("bar");
        });

        test("out-of-range and negative indices return the fallback (default undefined)", () => {
            const url = urlFor("https://voltis.test/foo/bar");

            expect(url.segment(5)).toBeUndefined();
            expect(url.segment(5, "x")).toBe("x");
            expect(url.segment(-1)).toBeUndefined();
            expect(urlFor("https://voltis.test/").segment(0)).toBeUndefined();
        });

        test("preserved empty segments are addressable by position", () => {
            const url = urlFor("https://voltis.test/foo//bar");

            expect(url.segment(1)).toBe("");
            expect(url.segment(2)).toBe("bar");
        });
    });

    describe("is(...patterns)", () => {
        test("is segment-bounded and matches any of the patterns", () => {
            const url = urlFor("https://voltis.test/admin/users");

            expect(url.is("admin/*")).toBe(true);
            expect(url.is("admin/users/*")).toBe(false);
            expect(url.is("nope", "admin/**")).toBe(true);
        });

        test("a trailing slash is insignificant — is('foo') matches both /foo and /foo/ (router-consistent)", () => {
            // The router matches against the trailing-slash-normalised path
            // (it routes /foo/ to the /foo route), and the pattern side is
            // normalised by normaliseRoutePath. is() must agree, otherwise a
            // middleware guard like is("admin/**") silently misbehaves on a
            // trailing-slash request the router treats as /admin.
            expect(urlFor("https://voltis.test/foo").is("foo")).toBe(true);
            expect(urlFor("https://voltis.test/foo/").is("foo")).toBe(true);
            expect(urlFor("https://voltis.test/admin/").is("admin/**")).toBe(true);
            expect(urlFor("https://voltis.test/admin/users/").is("admin/**")).toBe(true);
            // Multiple trailing slashes collapse the same way the router's
            // normaliseRoutePath strips them.
            expect(urlFor("https://voltis.test/foo//").is("foo")).toBe(true);
        });

        test("treating /foo/ as /foo means is('foo/*') does NOT match /foo/ — there is no segment after foo", () => {
            // The flip side of trailing-slash insignificance: '/foo/' is
            // equivalent to '/foo', which has nothing after 'foo', so the
            // single-segment wildcard has nothing to bind. Use 'foo/**' to
            // match '/foo' itself. (Contrast the pure PathPattern matcher,
            // which is positional and is tested separately.)
            expect(urlFor("https://voltis.test/foo/").is("foo/*")).toBe(false);
            expect(urlFor("https://voltis.test/foo/bar").is("foo/*")).toBe(true);
            expect(urlFor("https://voltis.test/foo/").is("foo/**")).toBe(true);
        });

        test("internal empty segments (from //) keep positional fidelity in matching, only trailing ones are trimmed", () => {
            // normaliseRoutePath strips trailing slashes but does NOT collapse
            // internal '//', so is() must match an internal empty segment with
            // '*' while still ignoring a trailing one.
            expect(urlFor("https://voltis.test/foo//bar").is("foo/*/bar")).toBe(true);
            expect(urlFor("https://voltis.test/foo//bar/").is("foo/*/bar")).toBe(true);
        });

        test("a non-final '**' throws end-to-end through url.is(), not only via PathPattern.compile directly", () => {
            // '**' is a greedy tail and is only valid as the FINAL pattern
            // segment; anything else is a programmer error. The throw must
            // surface through the public url.is() entry point — pin it here so a
            // refactor that swallowed it (e.g. wrapping compile in a try) can't
            // ship a silently-non-matching pattern.
            const url = urlFor("https://voltis.test/a/x/b");

            expect(() => url.is("a/**/b")).toThrow("'**' greedy wildcard may only appear as the final segment");
        });
    });

    describe("host / httpHost / port — default-port omission", () => {
        test("https on the default 443 omits the port", () => {
            const url = urlFor("https://voltis.test/x");

            expect(url.host).toBe("voltis.test");
            expect(url.port).toBe(443);
            expect(url.httpHost).toBe("voltis.test");
            expect(url.schemeAndHttpHost).toBe("https://voltis.test");
            expect(url.root).toBe("https://voltis.test");
        });

        test("http on the default 80 omits the port", () => {
            const url = urlFor("http://voltis.test/x");

            expect(url.port).toBe(80);
            expect(url.httpHost).toBe("voltis.test");
        });

        test("a non-default port is rendered", () => {
            expect(urlFor("https://voltis.test:8443/x").httpHost).toBe("voltis.test:8443");
            expect(urlFor("http://voltis.test:8080/x").root).toBe("http://voltis.test:8080");
        });
    });

    describe("scheme / isSecure", () => {
        test("reflect the request scheme in direct mode", () => {
            expect(urlFor("https://voltis.test/x").isSecure()).toBe(true);
            expect(urlFor("https://voltis.test/x").scheme).toBe("https");
            expect(urlFor("http://voltis.test/x").isSecure()).toBe(false);
        });
    });

    describe("proxy overlay beats the native parse", () => {
        test("effective scheme/host/port come from ResolvedForwarding, not the locally-parsed URL", () => {
            const overlaid = new RequestUrl(
                new URL("http://0.0.0.0:3000/x?q=1"),
                new ResolvedForwarding(null, [], HttpScheme.Https, "api.example.com", 443, "", false)
            );

            expect(overlaid.scheme).toBe("https");
            expect(overlaid.host).toBe("api.example.com");
            expect(overlaid.httpHost).toBe("api.example.com");
            expect(overlaid.isSecure()).toBe(true);
            expect(overlaid.full()).toBe("https://api.example.com/x?q=1");
        });

        test("href is the NATIVE href, deliberately distinct from full()", () => {
            const overlaid = new RequestUrl(
                new URL("http://0.0.0.0:3000/x"),
                new ResolvedForwarding(null, [], HttpScheme.Https, "api.example.com", 443, "", false)
            );

            expect(overlaid.href).toBe(overlaid.native.href);
            expect(overlaid.href).not.toBe(overlaid.full());
        });
    });

    describe("full() / fullWithoutQuery() / fullWithQuery()", () => {
        test("full() includes the query but not the fragment", () => {
            expect(urlFor("https://voltis.test/users?q=1").full()).toBe("https://voltis.test/users?q=1");
            expect(urlFor("https://voltis.test/users").full()).toBe("https://voltis.test/users");
            expect(urlFor("https://voltis.test/p?q=1#frag").full()).toBe("https://voltis.test/p?q=1");
        });

        test("fullWithoutQuery() drops the query", () => {
            expect(urlFor("https://voltis.test/users?q=1").fullWithoutQuery()).toBe("https://voltis.test/users");
        });

        test("fullWithQuery() merges (append), overrides on collision, and supports array values", () => {
            expect(urlFor("https://voltis.test/users?q=1").fullWithQuery({ page: "2" }))
                .toBe("https://voltis.test/users?q=1&page=2");
            expect(urlFor("https://voltis.test/users?q=1").fullWithQuery({ q: "2" }))
                .toBe("https://voltis.test/users?q=2");
            expect(urlFor("https://voltis.test/users").fullWithQuery({ tag: ["a", "b"] }))
                .toBe("https://voltis.test/users?tag=a&tag=b");
        });

        test("fullWithQuery() does not mutate the request's own query", () => {
            const url = urlFor("https://voltis.test/users?q=1");
            url.fullWithQuery({ page: "2" });

            expect(url.searchParams.get("page")).toBeNull();
            expect(url.searchParams.get("q")).toBe("1");
        });

        test("toString() equals full()", () => {
            const url = urlFor("https://voltis.test/users?q=1");

            expect(url.toString()).toBe(url.full());
            expect(`${url}`).toBe("https://voltis.test/users?q=1");
        });
    });

    describe("path / decodedPath", () => {
        test("path is the raw (encoded) pathname; decodedPath decodes it", () => {
            const url = urlFor("https://voltis.test/users/%C3%A9");

            expect(url.path).toBe("/users/%C3%A9");
            expect(url.decodedPath).toBe("/users/é");
        });

        test("decodedPath falls back to the raw path on a malformed escape (never throws)", () => {
            // %C3 alone is an incomplete UTF-8 sequence — decodeURIComponent
            // throws, and we return the raw path rather than propagating it.
            const url = urlFor("https://voltis.test/%C3");

            expect(() => url.decodedPath).not.toThrow();
            expect(url.decodedPath).toBe(url.path);
        });

        test("an encoded slash %2F is a single segment, not a separator", () => {
            const url = urlFor("https://voltis.test/a%2Fb");

            expect(url.segments()).toEqual(["a%2Fb"]);
        });
    });

    describe("native escape hatch + searchParams regression", () => {
        test("searchParams is the live native URLSearchParams", () => {
            const url = urlFor("https://voltis.test/users?q=hello&tag=a&tag=b");
            const raw = url.searchParams;

            expect(raw).toBeInstanceOf(URLSearchParams);
            expect(raw.get("q")).toBe("hello");
            expect(raw.getAll("tag")).toEqual(["a", "b"]);
            expect(url.searchParams).toBe(url.native.searchParams);
        });

        test("native exposes the underlying URL; pathname/hash delegate to it", () => {
            const url = urlFor("https://voltis.test/p?q=1#frag");

            expect(url.native).toBeInstanceOf(URL);
            expect(url.pathname).toBe("/p");
            expect(url.hash).toBe("#frag");
        });
    });

    describe("request.url is memoised", () => {
        test("returns the same RequestUrl instance across calls", () => {
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/x"));

            expect(request.url).toBe(request.url);
        });
    });

    describe("IPv6 literal host", () => {
        test("a direct-mode IPv6 host keeps its brackets through host / httpHost / full", () => {
            const url = urlFor("http://[2001:db8::1]:8080/x");

            expect(url.host).toBe("[2001:db8::1]");
            expect(url.httpHost).toBe("[2001:db8::1]:8080");
            expect(url.full()).toBe("http://[2001:db8::1]:8080/x");
        });

        test("a proxy-resolved (bracketed) IPv6 host renders correctly through httpHost and full()", () => {
            // The resolver canonicalises a forwarded IPv6 host to the
            // bracketed form, so the authority composes unambiguously here.
            const overlaid = new RequestUrl(
                new URL("http://0.0.0.0:3000/x"),
                new ResolvedForwarding(null, [], HttpScheme.Https, "[2001:db8::1]", 8443, "", false)
            );

            expect(overlaid.host).toBe("[2001:db8::1]");
            expect(overlaid.httpHost).toBe("[2001:db8::1]:8443");
            expect(overlaid.full()).toBe("https://[2001:db8::1]:8443/x");
        });
    });

    describe("fullWithQuery edge cases", () => {
        test("empty params returns the URL with its existing query unchanged", () => {
            expect(urlFor("https://voltis.test/users?q=1").fullWithQuery({}))
                .toBe("https://voltis.test/users?q=1");
        });

        test("an empty-array value removes the key", () => {
            expect(urlFor("https://voltis.test/users?q=1&tag=a").fullWithQuery({ tag: [] }))
                .toBe("https://voltis.test/users?q=1");
        });

        test("adds a query to a URL that had none", () => {
            expect(urlFor("https://voltis.test/users").fullWithQuery({ page: "2" }))
                .toBe("https://voltis.test/users?page=2");
        });
    });

    describe("decodedPath — multibyte", () => {
        test("decodes a percent-encoded emoji", () => {
            const url = urlFor("https://voltis.test/%F0%9F%98%80");

            expect(url.path).toBe("/%F0%9F%98%80");
            expect(url.decodedPath).toBe("/\u{1F600}");
        });
    });
});
