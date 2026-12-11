import { describe, expect, test } from "bun:test";

import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";
import { OffsetPageUrlBuilder } from "#voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import type { PageLinkOptions } from "#voltis/modules/Pagination/Links/Types/PageLinkOptions";
import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import type { PaginationParameterNames } from "#voltis/modules/Pagination/Types/PaginationParameterNames";
import { testRequest, testRequestBehindTrustedProxy } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The URL of any page number and the links of a numbered page: what
 * `url(n)` writes and refuses, what `urlRange()` builds and where the
 * link-window ceiling stops it, how a page's own facts decide which of
 * first / previous / next / last exist, and how the parameter names and
 * link options reach the link.
 */

type OffsetParameterNames = Pick<PaginationParameterNames, "page" | "size">;

const DEFAULT_NAMES: OffsetParameterNames = { page: "page", size: "size" };

/** Values outside a positive-safe-integer domain. */
const NOT_A_POSITIVE_SAFE_INTEGER: readonly [label: string, value: unknown][] = [
    ["zero", 0],
    ["a negative number", -1],
    ["negative zero", -0],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an integer past the safe range", 2 ** 53],
    ["a numeric string", "3"],
];

/** A builder over the request at `url`, with a link-window ceiling of 100 unless a case sets its own. */
function builderFor(
    url: string,
    parameterNames: OffsetParameterNames = DEFAULT_NAMES,
    options: PageLinkOptions = {},
    maxLinkWindow: number | null = 100
): OffsetPageUrlBuilder
{
    return new OffsetPageUrlBuilder(testRequest(new Request(url)), parameterNames, maxLinkWindow, options);
}

function pageAt(page: number, facts: { readonly hasNext: boolean; readonly total: number | null }): OffsetPage<never>
{
    return new OffsetPage<never>({ items: [], page, size: 2, hasNext: facts.hasNext, total: facts.total });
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

describe("OffsetPageUrlBuilder", () => {
    describe("url(page)", () => {
        test("writes the page parameter over the request's query, carrying the size and the filters", () => {
            expect(builderFor("https://voltis.test/users?size=10&status=active").url(3))
                .toBe("https://voltis.test/users?size=10&status=active&page=3");
        });

        test("replaces an existing page once, never duplicated", () => {
            expect(builderFor("https://voltis.test/users?page=2&size=10").url(3))
                .toBe("https://voltis.test/users?size=10&page=3");
        });

        test("is never clamped — any positive whole number is a URL", () => {
            expect(builderFor("https://voltis.test/users").url(999_999)).toBe("https://voltis.test/users?page=999999");
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s is refused naming page", (_, page) => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users").url(page as never));

            expect(failure.optionName).toBe("page");
            expect(failure.message).toContain("Pagination option 'page' is invalid: takes a positive whole number — received");
        });
    });

    describe("urlRange(start, end) — a window of page URLs, bounded by the link-window ceiling", () => {
        test("builds every page from start to end inclusive, in order, over the request's query", () => {
            expect(builderFor("https://voltis.test/users?size=2").urlRange(2, 4)).toEqual([
                { page: 2, url: "https://voltis.test/users?size=2&page=2" },
                { page: 3, url: "https://voltis.test/users?size=2&page=3" },
                { page: 4, url: "https://voltis.test/users?size=2&page=4" },
            ]);
        });

        test("a window exactly as wide as the ceiling is built — the ceiling is inclusive", () => {
            expect(builderFor("https://voltis.test/users", DEFAULT_NAMES, {}, 3).urlRange(10, 12)).toHaveLength(3);
        });

        test("a window one page wider than the ceiling is refused naming end, quoting the window, its width and the ceiling", () => {
            const failure = captureOptionError(() => builderFor("https://voltis.test/users", DEFAULT_NAMES, {}, 3).urlRange(10, 13));

            expect(failure.optionName).toBe("end");
            expect(failure.message).toBe(
                "Pagination option 'end' is invalid: a window from 10 to 13 spans 4 pages, past the 3 that maxLinkWindow allows — " +
                "narrow the window, or pass maxLinkWindow: null at the call to lift the ceiling for this page."
            );
        });

        test("a null ceiling lifts the bound — the window is built however wide it is", () => {
            const pageUrls = builderFor("https://voltis.test/users", DEFAULT_NAMES, {}, null).urlRange(1, 1_000);

            expect(pageUrls).toHaveLength(1_000);
            expect(pageUrls.at(-1)).toEqual({ page: 1_000, url: "https://voltis.test/users?page=1000" });
        });

        test("the shape of start and end, and their order, are judged before the ceiling — a window both malformed and too wide names the shape", () => {
            const builder = builderFor("https://voltis.test/users", DEFAULT_NAMES, {}, 3);

            expect(captureOptionError(() => builder.urlRange(0, 1_000)).optionName).toBe("start");
            expect(captureOptionError(() => builder.urlRange(1, 1_000.5)).optionName).toBe("end");
            expect(captureOptionError(() => builder.urlRange(1_000, 1)).message)
                .toBe("Pagination option 'start' is invalid: must not exceed end — received 1000 with end 1.");
        });

        test("the ceiling bounds only urlRange() — url(n) and linksFor() are one URL each and never judged by it", () => {
            const builder = builderFor("https://voltis.test/users", DEFAULT_NAMES, {}, 1);

            expect(builder.url(500)).toBe("https://voltis.test/users?page=500");
            expect(builder.linksFor(pageAt(250, { hasNext: true, total: 1_000 })).last).toBe("https://voltis.test/users?page=500");
        });
    });

    describe("linksFor(page)", () => {
        test("a middle page links first, previous, next and last", () => {
            expect(builderFor("https://voltis.test/users?size=2").linksFor(pageAt(2, { hasNext: true, total: 6 }))).toEqual({
                first: "https://voltis.test/users?size=2&page=1",
                previous: "https://voltis.test/users?size=2&page=1",
                next: "https://voltis.test/users?size=2&page=3",
                last: "https://voltis.test/users?size=2&page=3",
            });
        });

        test("the first page has no previous link", () => {
            expect(builderFor("https://voltis.test/users").linksFor(pageAt(1, { hasNext: true, total: 6 })).previous).toBeNull();
        });

        test("the last page has no next link", () => {
            expect(builderFor("https://voltis.test/users").linksFor(pageAt(3, { hasNext: false, total: 6 })).next).toBeNull();
        });

        test("a page without a total has no last link — null, never a guess", () => {
            const links = builderFor("https://voltis.test/users").linksFor(pageAt(2, { hasNext: true, total: null }));

            expect(links.last).toBeNull();
            expect(links.first).toBe("https://voltis.test/users?page=1");
        });

        test("a single page links only itself: first and last coincide, previous and next are null", () => {
            expect(builderFor("https://voltis.test/users").linksFor(pageAt(1, { hasNext: false, total: 2 }))).toEqual({
                first: "https://voltis.test/users?page=1",
                previous: null,
                next: null,
                last: "https://voltis.test/users?page=1",
            });
        });
    });

    describe("renamed parameters", () => {
        const RENAMED: OffsetParameterNames = { page: "p", size: "size" };

        test("links are written with the given name", () => {
            expect(builderFor("https://voltis.test/users?p=1", RENAMED).url(3)).toBe("https://voltis.test/users?p=3");
        });

        test("under a rename the default name is an ordinary query key and is carried", () => {
            expect(builderFor("https://voltis.test/users?page=9", RENAMED).url(3)).toBe("https://voltis.test/users?page=9&p=3");
        });
    });

    describe("behind a trusted proxy", () => {
        test("the forwarded origin and prefix reach the link", () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/api" },
            }));

            expect(new OffsetPageUrlBuilder(request, DEFAULT_NAMES, 100).url(3)).toBe("https://api.example.com/api/users?page=3");
        });
    });

    describe("link options", () => {
        test.each(["page", "size"])("links.query may not name '%s' — a page parameter of the numbered page", (name) => {
            expect(() => builderFor("https://voltis.test/users", DEFAULT_NAMES, { query: { [name]: "x" } }))
                .toThrow(PaginationOptionError);
        });

        test("links.query, links.path and links.fragment reach every link", () => {
            const builder = builderFor("https://voltis.test/users", DEFAULT_NAMES, { query: { view: "compact" }, path: "/v2/users", fragment: "results" });

            expect(builder.url(3)).toBe("https://voltis.test/v2/users?view=compact&page=3#results");
            expect(builder.linksFor(pageAt(1, { hasNext: false, total: null })).first)
                .toBe("https://voltis.test/v2/users?view=compact&page=1#results");
        });
    });
});
