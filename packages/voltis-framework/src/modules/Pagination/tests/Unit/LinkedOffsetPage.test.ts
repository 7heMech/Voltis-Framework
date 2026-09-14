import { describe, expect, test } from "bun:test";

import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";
import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";
import { OffsetPageUrlBuilder } from "@voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import type { PageLinkOptions } from "@voltis/modules/Pagination/Links/Types/PageLinkOptions";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import type { OffsetPageFields } from "@voltis/modules/Pagination/OffsetPage";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The numbered page that carries its links and can name the URL of any
 * page: the links derived from its own facts, `url(n)` / `urlRange()`
 * and the link-window ceiling the latter is judged by, what `through()`
 * keeps, the envelope — and the property that the URL builder (and the
 * request behind it) never becomes part of the page's enumerable
 * surface.
 */

type Item = { readonly id: number };

/** The page's own enumerable properties, in declaration order — and nothing else. */
const PUBLIC_FIELDS: readonly string[] = ["items", "page", "size", "hasNext", "hasPrevious", "total", "lastPage", "from", "to", "links"];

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

function items(...ids: number[]): readonly Item[]
{
    return ids.map((id) => ({ id }));
}

/** A builder over the request at `url`, with a link-window ceiling of 100 unless a case sets its own. */
function builderFor(
    url: string = "https://voltis.test/users?size=2",
    options: PageLinkOptions = {},
    maxLinkWindow: number | null = 100
): OffsetPageUrlBuilder
{
    return new OffsetPageUrlBuilder(testRequest(new Request(url)), { page: "page", size: "size" }, maxLinkWindow, options);
}

/** Page 2 of 3 over six rows at size 2, unless a field is overridden. */
function linkedPage(overrides: Partial<OffsetPageFields<Item>> = {}): LinkedOffsetPage<Item>
{
    return new LinkedOffsetPage<Item>({ items: items(3, 4), page: 2, size: 2, hasNext: true, total: 6, ...overrides }, builderFor());
}

/** Page 1 of 10 000 — a set large enough that a window over it is bounded only by the ceiling. */
function pageOfLargeSet(maxLinkWindow: number | null): LinkedOffsetPage<Item>
{
    return new LinkedOffsetPage<Item>(
        { items: items(1, 2), page: 1, size: 2, hasNext: true, total: 20_000 },
        builderFor("https://voltis.test/users?size=2", {}, maxLinkWindow)
    );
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

describe("LinkedOffsetPage", () => {
    describe("what a linked page carries", () => {
        test("is an OffsetPage whose links are derived from its own facts", () => {
            const page = linkedPage();

            expect(page).toBeInstanceOf(OffsetPage);
            expect(page.lastPage).toBe(3);
            expect(page.links).toEqual({
                first: "https://voltis.test/users?size=2&page=1",
                previous: "https://voltis.test/users?size=2&page=1",
                next: "https://voltis.test/users?size=2&page=3",
                last: "https://voltis.test/users?size=2&page=3",
            });
        });

        test("the first page has no previous link, the last page no next link, and a page without a total no last link", () => {
            expect(linkedPage({ items: items(1, 2), page: 1 }).links.previous).toBeNull();
            expect(linkedPage({ items: items(5, 6), page: 3, hasNext: false }).links.next).toBeNull();
            expect(linkedPage({ total: null }).links.last).toBeNull();
        });

        test("the builder and its request are not own properties — Object.keys shows only the page's facts", () => {
            expect(Object.keys(linkedPage())).toEqual([...PUBLIC_FIELDS]);
        });
    });

    describe("url(page) and urlRange(start, end) — any page number, from the same request", () => {
        test("url(n) writes the page over the request's query", () => {
            expect(linkedPage().url(5)).toBe("https://voltis.test/users?size=2&page=5");
        });

        test("url(n) past lastPage is still a URL — never clamped", () => {
            const page = linkedPage();

            expect(page.lastPage).toBe(3);
            expect(page.url(7)).toBe("https://voltis.test/users?size=2&page=7");
        });

        test("url(n) and the links share one builder — links.next is url(page + 1)", () => {
            const page = linkedPage();

            expect(page.links.next).toBe(page.url(3));
            expect(page.links.first).toBe(page.url(1));
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("url(%s) is refused naming page", (_, value) => {
            const failure = captureOptionError(() => linkedPage().url(value as never));

            expect(failure.optionName).toBe("page");
            expect(failure.message).toContain("takes a positive whole number — received");
        });

        test("urlRange(1, 3) is every page from 1 to 3 in order, each with its number and URL", () => {
            expect(linkedPage().urlRange(1, 3)).toEqual([
                { page: 1, url: "https://voltis.test/users?size=2&page=1" },
                { page: 2, url: "https://voltis.test/users?size=2&page=2" },
                { page: 3, url: "https://voltis.test/users?size=2&page=3" },
            ]);
        });

        test("urlRange(2, 2) is the single page", () => {
            expect(linkedPage().urlRange(2, 2)).toEqual([{ page: 2, url: "https://voltis.test/users?size=2&page=2" }]);
        });

        test("urlRange past lastPage still names URLs — never clamped", () => {
            expect(linkedPage().urlRange(3, 5).map((pageUrl) => pageUrl.page)).toEqual([3, 4, 5]);
        });

        test("urlRange(3, 1) is refused — start must not exceed end", () => {
            const failure = captureOptionError(() => linkedPage().urlRange(3, 1));

            expect(failure.optionName).toBe("start");
            expect(failure.message).toBe("Pagination option 'start' is invalid: must not exceed end — received 3 with end 1.");
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("urlRange(%s, 2) is refused naming start", (_, value) => {
            const failure = captureOptionError(() => linkedPage().urlRange(value as never, 2));

            expect(failure.optionName).toBe("start");
            expect(failure.message).toContain("takes a positive whole number — received");
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("urlRange(1, %s) is refused naming end", (_, value) => {
            const failure = captureOptionError(() => linkedPage().urlRange(1, value as never));

            expect(failure.optionName).toBe("end");
            expect(failure.message).toContain("takes a positive whole number — received");
        });
    });

    describe("urlRange() under the link-window ceiling — lastPage is the client's to grow, so a window over the whole set is bounded", () => {
        test("urlRange(1, page.lastPage) over a set with more pages than the ceiling is refused naming end, never built page by page", () => {
            const page = pageOfLargeSet(100);

            expect(page.lastPage).toBe(10_000);

            const failure = captureOptionError(() => page.urlRange(1, page.lastPage as number));

            expect(failure.optionName).toBe("end");
            expect(failure.message).toContain("a window from 1 to 10000 spans 10000 pages, past the 100 that maxLinkWindow allows");
        });

        test("a window exactly as wide as the ceiling is built, anywhere in the set", () => {
            expect(pageOfLargeSet(100).urlRange(9_901, 10_000)).toHaveLength(100);
        });

        test("a null ceiling — the call's opt-out — builds the window over the whole set", () => {
            expect(pageOfLargeSet(null).urlRange(1, 10_000)).toHaveLength(10_000);
        });

        test("through() keeps the builder, so a mapped page is bounded by the same ceiling", () => {
            const mapped = pageOfLargeSet(3).through((item) => item.id);

            expect(mapped.urlRange(1, 3)).toHaveLength(3);
            expect(captureOptionError(() => mapped.urlRange(1, 4)).optionName).toBe("end");
        });

        test("the ceiling lives on the builder, not the page — Object.keys still shows only the page's facts", () => {
            expect(Object.keys(pageOfLargeSet(3))).toEqual([...PUBLIC_FIELDS]);
        });
    });

    describe("the next page must be nameable", () => {
        test("a page at the safe-integer ceiling that reports a next page is refused — page + 1 cannot be linked", () => {
            expect(() => new LinkedOffsetPage({ items: [], page: Number.MAX_SAFE_INTEGER, size: 1, hasNext: true, total: null }, builderFor()))
                .toThrow(PageInvariantError);
            expect(() => new LinkedOffsetPage({ items: [], page: Number.MAX_SAFE_INTEGER, size: 1, hasNext: true, total: null }, builderFor()))
                .toThrow(`page ${Number.MAX_SAFE_INTEGER} reports a next page, but page ${Number.MAX_SAFE_INTEGER} + 1 lies past the safe-integer ceiling`);
        });

        test("the same page with no next page is legal — it links first, and previous", () => {
            const page = new LinkedOffsetPage({ items: [], page: Number.MAX_SAFE_INTEGER, size: 1, hasNext: false, total: null }, builderFor());

            expect(page.links.next).toBeNull();
            expect(page.links.previous).toBe(`https://voltis.test/users?size=2&page=${Number.MAX_SAFE_INTEGER - 1}`);
        });
    });

    describe("through(mapper)", () => {
        test("maps the rows into a new LinkedOffsetPage that links identically and keeps url(n)", () => {
            const original = linkedPage();
            const mapped = original.through((item, index) => `${index}:${item.id}`);

            expect(mapped).toBeInstanceOf(LinkedOffsetPage);
            expect(mapped).not.toBe(original);
            expect(mapped.items).toEqual(["0:3", "1:4"]);
            expect(mapped.page).toBe(2);
            expect(mapped.total).toBe(6);
            expect(mapped.links).toEqual(original.links);
            expect(mapped.url(9)).toBe(original.url(9));
            expect(original.items).toEqual(items(3, 4));
        });
    });

    describe("toJSON() — the { data, meta, links } envelope", () => {
        test("is exactly data, the nine meta facts and the four links", () => {
            expect(linkedPage().toJSON()).toEqual({
                data: items(3, 4),
                meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
                links: {
                    first: "https://voltis.test/users?size=2&page=1",
                    previous: "https://voltis.test/users?size=2&page=1",
                    next: "https://voltis.test/users?size=2&page=3",
                    last: "https://voltis.test/users?size=2&page=3",
                },
            });
        });

        test("JSON.stringify(page) serialises through toJSON — never the builder or the request", () => {
            const page = linkedPage();
            const serialised = JSON.stringify(page);

            expect(serialised).toBe(JSON.stringify(page.toJSON()));
            expect(serialised).not.toContain("urlBuilder");
            expect(serialised).not.toContain("request");
        });

        test("response.xml(page.toJSON()) serialises the envelope, with an absent link as an empty element", () => {
            const page = new LinkedOffsetPage<Item>({ items: items(1), page: 1, size: 1, hasNext: false, total: null }, builderFor("https://voltis.test/users"));

            expect(new HttpResponse().xml(page.toJSON()).body).toBe(
                "<data><id>1</id></data>" +
                "<meta><page>1</page><size>1</size><count>1</count><total/><lastPage/><from>1</from><to>1</to>" +
                "<hasNext>false</hasNext><hasPrevious>false</hasPrevious></meta>" +
                "<links><first>https://voltis.test/users?page=1</first><previous/><next/><last/></links>"
            );
        });

        test("response.xml(page) over the instance itself walks only the page's facts — the builder and the request never reach the document", () => {
            const body = new HttpResponse().xml(linkedPage()).body;

            expect(body).toContain("<page>2</page>");
            expect(body).toContain("<links><first>");
            expect(body).not.toContain("urlBuilder");
            expect(body).not.toContain("linkBuilder");
            expect(body).not.toContain("<request>");
        });
    });
});
