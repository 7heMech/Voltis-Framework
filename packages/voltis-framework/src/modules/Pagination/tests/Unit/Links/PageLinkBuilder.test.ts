import { describe, expect, test } from "bun:test";

import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageLinkBuilder } from "#voltis/modules/Pagination/Links/PageLinkBuilder";
import type { PageLinkOptions } from "#voltis/modules/Pagination/Links/Types/PageLinkOptions";
import { testRequest, testRequestBehindTrustedProxy } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The one place a link touches the request URL: what a link is built
 * from (the current request's proxy-aware URL and query), how the page
 * parameters and the link options combine, and what each option
 * refuses. The keyset and offset builders compose this one and are
 * pinned beside it.
 */

const PAGE_PARAMETER_NAMES: readonly string[] = ["page", "size", "after", "before"];

function builderFor(url: string, options: PageLinkOptions = {}): PageLinkBuilder
{
    return new PageLinkBuilder(testRequest(new Request(url)), PAGE_PARAMETER_NAMES, options);
}

function captureOptionError(build: () => unknown): PaginationOptionError
{
    try
    {
        build();
    }
    catch (thrown)
    {
        if (thrown instanceof PaginationOptionError)
        {
            return thrown;
        }

        throw new Error(`expected a PaginationOptionError, received ${String(thrown)}`);
    }

    throw new Error("expected the option to be refused, but it was accepted");
}

describe("PageLinkBuilder", () => {
    describe("a link is the current request's URL with the page parameters written over its query", () => {
        test("the request's origin, path and query are kept and the page parameter is appended", () => {
            expect(builderFor("https://voltis.test/users?status=active").url({ page: "2" }))
                .toBe("https://voltis.test/users?status=active&page=2");
        });

        test("an existing value of a page parameter is replaced once, never duplicated", () => {
            expect(builderFor("https://voltis.test/users?page=1&sort=name").url({ page: "2" }))
                .toBe("https://voltis.test/users?sort=name&page=2");
        });

        test("a parameter given as an empty array is removed — how a keyset link drops the opposite cursor", () => {
            expect(builderFor("https://voltis.test/users?before=B&size=2").url({ after: "N", before: [] }))
                .toBe("https://voltis.test/users?size=2&after=N");
        });

        test("with no path or fragment option the link is exactly what request.url.fullWithQuery renders", () => {
            const request = testRequest(new Request("https://voltis.test/users?q=1"));
            const builder = new PageLinkBuilder(request, PAGE_PARAMETER_NAMES, {});

            expect(builder.url({ page: "2" })).toBe(request.url.fullWithQuery({ page: "2" }));
        });

        test("building a link never mutates the request's own query", () => {
            const request = testRequest(new Request("https://voltis.test/users?page=1"));

            new PageLinkBuilder(request, PAGE_PARAMETER_NAMES).url({ page: "2" });

            expect(request.url.searchParams.get("page")).toBe("1");
        });
    });

    describe("encoding", () => {
        test("an existing query round-trips its encoding — a plus stays a space, an encoded ampersand stays encoded", () => {
            expect(builderFor("https://voltis.test/users?q=a+b").url({ page: "2" }))
                .toBe("https://voltis.test/users?q=a+b&page=2");
            expect(builderFor("https://voltis.test/users?q=a%26b").url({ page: "2" }))
                .toBe("https://voltis.test/users?q=a%26b&page=2");
        });

        test("a parameter value carrying '&', '=', '#', a space and an emoji is percent-encoded and decodes back to itself", () => {
            const link = builderFor("https://voltis.test/users").url({ after: "a&b=c#d e \u{1F642}" });

            expect(link).toBe("https://voltis.test/users?after=a%26b%3Dc%23d+e+%F0%9F%99%82");
            expect(new URL(link).searchParams.get("after")).toBe("a&b=c#d e \u{1F642}");
        });
    });

    describe("behind a trusted proxy", () => {
        test("the forwarded scheme, host, port and prefix form the link's origin and base path", () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users?size=2", {
                headers: {
                    "X-Forwarded-Proto": "https",
                    "X-Forwarded-Host": "api.example.com",
                    "X-Forwarded-Port": "8443",
                    "X-Forwarded-Prefix": "/api",
                },
            }));

            expect(new PageLinkBuilder(request, PAGE_PARAMETER_NAMES).url({ page: "2" }))
                .toBe("https://api.example.com:8443/api/users?size=2&page=2");
        });

        test("a port that is the default for the forwarded scheme is omitted", () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com" },
            }));

            expect(new PageLinkBuilder(request, PAGE_PARAMETER_NAMES).url({ page: "2" }))
                .toBe("https://api.example.com/users?page=2");
        });

        test("an untrusted peer's forwarded host and prefix are ignored — the link keeps the request's own origin and path", () => {
            const request = testRequestBehindTrustedProxy(
                new Request("https://voltis.test/users", {
                    headers: { "X-Forwarded-Host": "evil.example", "X-Forwarded-Prefix": "/api" },
                }),
                { remoteIp: "203.0.113.9" } // outside the trusted range: a direct client, not a proxy
            );

            expect(new PageLinkBuilder(request, PAGE_PARAMETER_NAMES).url({ page: "2" }))
                .toBe("https://voltis.test/users?page=2");
        });
    });

    describe("links.query — extra values beneath the page parameters", () => {
        test("is written into every link, over the request's own value for the same key", () => {
            expect(builderFor("https://voltis.test/users?view=full", { query: { view: "compact" } }).url({ page: "2" }))
                .toBe("https://voltis.test/users?view=compact&page=2");
        });

        test("sits beneath the page parameters — a page parameter written by the link is never clobbered", () => {
            // Refused by name at construction; this pins the spread order
            // that would hold even for a name the refusal did not know.
            const builder = new PageLinkBuilder(testRequest(new Request("https://voltis.test/users")), ["page"], { query: { after: "x" } });

            expect(builder.url({ after: "N" })).toBe("https://voltis.test/users?after=N");
        });

        test.each([...PAGE_PARAMETER_NAMES])("a key naming the page parameter '%s' is refused — the links own it", (name) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { query: { [name]: "9" } }));

            expect(failure.optionName).toBe("links.query");
            expect(failure.message).toBe(
                `Pagination option 'links.query' is invalid: received the key '${name}', which names a page parameter — the links own it; remove it.`
            );
        });

        test("a non-string value is refused naming the key", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { query: { view: 1 as never } }));

            expect(failure.optionName).toBe("links.query.view");
            expect(failure.message).toBe("Pagination option 'links.query.view' is invalid: takes a string — received 1.");
        });

        test("an empty key is refused — a key names a query parameter", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { query: { "": "x" } }));

            expect(failure.optionName).toBe("links.query");
            expect(failure.message).toContain("received an empty key");
        });

        test.each([
            ["a string", "view=compact"],
            ["an array", ["view"]],
            ["null", null],
        ])("%s in place of the object is refused naming links.query", (_, query) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { query: query as never }));

            expect(failure.optionName).toBe("links.query");
            expect(failure.message).toContain("takes an object of string values — received");
        });
    });

    describe("links.fragment", () => {
        test("is appended after '#', after the query", () => {
            expect(builderFor("https://voltis.test/users", { fragment: "results" }).url({ page: "2" }))
                .toBe("https://voltis.test/users?page=2#results");
        });

        test("is appended to a link that has no query at all", () => {
            expect(builderFor("https://voltis.test/users", { fragment: "results" }).url({}))
                .toBe("https://voltis.test/users#results");
        });

        test.each([
            ["a leading '#'", "#results"],
            ["whitespace", "top results"],
            ["a tab", "a\tb"],
            ["a NUL", "a\x00b"],
            ["DEL", "a\x7Fb"],
        ])("%s is refused naming links.fragment", (_, fragment) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { fragment }));

            expect(failure.optionName).toBe("links.fragment");
            expect(failure.message).toContain("a fragment carries no '#', whitespace or control character.");
        });

        test("an empty fragment is refused — it names no location", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { fragment: "" }));

            expect(failure.message).toBe(
                "Pagination option 'links.fragment' is invalid: takes the text after '#', such as 'results' — received ''."
            );
        });

        test("a non-string fragment is refused", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { fragment: 1 as never }));

            expect(failure.message).toContain("takes the text after '#', such as 'results' — received 1.");
        });

        test("the options are judged at construction — before any link is built", () => {
            expect(() => new PageLinkBuilder(testRequest(new Request("https://voltis.test/users")), PAGE_PARAMETER_NAMES, { fragment: "#x" }))
                .toThrow(PaginationOptionError);
        });
    });

    describe("links.path — a same-origin path replacing the request's own", () => {
        test("replaces the path and keeps the query", () => {
            expect(builderFor("https://voltis.test/users?size=2", { path: "/v2/users" }).url({ page: "2" }))
                .toBe("https://voltis.test/v2/users?size=2&page=2");
        });

        test("keeps the forwarded base path in front of it", () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/api" },
            }));

            expect(new PageLinkBuilder(request, PAGE_PARAMETER_NAMES, { path: "/v2/users" }).url({ page: "2" }))
                .toBe("https://api.example.com/api/v2/users?page=2");
        });

        test("composes with a fragment", () => {
            expect(builderFor("https://voltis.test/users", { path: "/v2/users", fragment: "results" }).url({ page: "2" }))
                .toBe("https://voltis.test/v2/users?page=2#results");
        });

        test.each([
            ["a protocol-relative reference", "//evil.example/x"],
            ["a backslash-led reference", "\\\\evil.example"],
            ["a slash-backslash reference", "/\\evil.example"],
            ["a bare host", "evil.example"],
            ["an absolute URL", "https://evil.example/x"],
            ["a tab hidden in a leading slash run", "/\t/evil.example"],
        ])("%s is refused as not same-origin", (_, path) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { path }));

            expect(failure.optionName).toBe("links.path");
            expect(failure.message).toContain("use a same-origin, path-absolute reference such as '/v2/users' (no scheme or authority).");
        });

        test.each([
            ["a query", "/users?x=1"],
            ["a fragment", "/users#f"],
            ["a NUL", "/a\x00b"],
            ["a space", "/a b"],
            ["a backslash", "/a\\b"],
            ["DEL", "/a\x7Fb"],
        ])("%s is refused — a path carries no query, fragment, backslash, whitespace or control character", (_, path) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { path }));

            expect(failure.optionName).toBe("links.path");
            expect(failure.message).toContain("a path carries no query, fragment, backslash, whitespace or control character.");
        });

        test.each([
            ["a parent segment", "/../admin"],
            ["a parent segment after a real one", "/v2/../admin"],
            ["a trailing parent segment", "/v2/.."],
            ["a current-directory segment", "/./admin"],
            ["a percent-encoded parent segment", "/%2e%2e/admin"],
            ["an upper-case percent-encoded parent segment", "/%2E%2E/admin"],
            ["a half-encoded parent segment", "/.%2e/admin"],
            ["a percent-encoded current-directory segment", "/%2e/admin"],
        ])("%s is refused — the URL parser would resolve it, so the path must be written resolved", (_, path) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { path }));

            expect(failure.optionName).toBe("links.path");
            expect(failure.message).toContain("a path carries no '.' or '..' segment; write the resolved path.");
        });

        test("a dot segment is refused at construction even behind a forwarded base path — the link could otherwise climb out of the mount", () => {
            // Regression: `Uri.withPath` resolves `/api/../admin` to
            // `/admin`, which would silently drop the prefix the proxy
            // mounted the app under.
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/api" },
            }));

            for (const path of ["/../admin", "/%2e%2e/admin"])
            {
                const failure = captureOptionError(() => new PageLinkBuilder(request, PAGE_PARAMETER_NAMES, { path }));

                expect(failure.optionName).toBe("links.path");
            }
        });

        test.each([
            ["a segment that merely starts with a dot", "/.well-known/users"],
            ["a segment with a dot inside it", "/v2/users.json"],
            ["a segment ending in a dot", "/v2/users."],
            ["three dots", "/.../users"],
        ])("%s is not a dot segment and is accepted", (_, path) => {
            expect(builderFor("https://voltis.test/users", { path }).url({ page: "2" }))
                .toBe(`https://voltis.test${path}?page=2`);
        });

        test("an empty path is refused", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { path: "" }));

            expect(failure.message).toBe(
                "Pagination option 'links.path' is invalid: takes a same-origin path such as '/v2/users' — received ''."
            );
        });

        test("a non-string path is refused", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", { path: 1 as never }));

            expect(failure.message).toContain("takes a same-origin path such as '/v2/users' — received 1.");
        });
    });
});
