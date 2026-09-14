import { describe, expect, test } from "bun:test";

import { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "@voltis/modules/Pagination/LinkedPage";
import { OffsetPageUrlBuilder } from "@voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { Page } from "@voltis/modules/Pagination/Page";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import { testContext, testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * What a client receives: each page class handed to
 * `context.response.json(page)` and parsed back from the body. The
 * envelope is `{ data, meta }` — `{ data, meta, links }` for a linked
 * page — with every key always present and every absence `null`, so a
 * client can rely on the shape without a schema of its own.
 */

type Item = { readonly id: number };

const NEXT = "next-token" as Cursor;

function items(...ids: number[]): readonly Item[]
{
    return ids.map((id) => ({ id }));
}

/** The parsed JSON body `response.json(page)` writes, plus the media type it declares. */
function respondWith(page: unknown): { readonly body: unknown; readonly contentType: string | null }
{
    const context = testContext(new Request("https://voltis.test/users"));
    const response = context.response.json(page);
    const body = response.body;

    if (typeof body !== "string")
    {
        throw new Error("expected response.json() to write a string body");
    }

    return { body: JSON.parse(body) as unknown, contentType: response.headers.get("Content-Type") };
}

function offsetUrlBuilder(): OffsetPageUrlBuilder
{
    return new OffsetPageUrlBuilder(testRequest(new Request("https://voltis.test/users?size=2")), { page: "page", size: "size" }, 100);
}

describe("the JSON envelope a response writes for a page", () => {
    test("a Page is { data, meta } with the six meta facts, declared as JSON", () => {
        const response = respondWith(new Page({ items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: null }));

        expect(response.contentType).toBe("application/json; charset=utf-8");
        expect(response.body).toEqual({
            data: [{ id: 1 }, { id: 2 }],
            meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: "next-token", previousCursor: null },
        });
    });

    test("an OffsetPage is { data, meta } with the nine meta facts", () => {
        const response = respondWith(new OffsetPage({ items: items(3, 4), page: 2, size: 2, hasNext: true, total: 6 }));

        expect(response.body).toEqual({
            data: [{ id: 3 }, { id: 4 }],
            meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
        });
    });

    test("a LinkedPage adds links beside data and meta", () => {
        const response = respondWith(new LinkedPage(
            { items: items(1), size: 1, nextCursor: NEXT, previousCursor: null },
            { next: "https://voltis.test/users?size=1&after=next-token", previous: null }
        ));

        expect(response.body).toEqual({
            data: [{ id: 1 }],
            meta: { size: 1, count: 1, hasNext: true, hasPrevious: false, nextCursor: "next-token", previousCursor: null },
            links: { next: "https://voltis.test/users?size=1&after=next-token", previous: null },
        });
    });

    test("a LinkedOffsetPage adds the four navigation links beside data and meta", () => {
        const response = respondWith(new LinkedOffsetPage(
            { items: items(3, 4), page: 2, size: 2, hasNext: true, total: 6 },
            offsetUrlBuilder()
        ));

        expect(response.body).toEqual({
            data: [{ id: 3 }, { id: 4 }],
            meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
            links: {
                first: "https://voltis.test/users?size=2&page=1",
                previous: "https://voltis.test/users?size=2&page=1",
                next: "https://voltis.test/users?size=2&page=3",
                last: "https://voltis.test/users?size=2&page=3",
            },
        });
    });

    test("the output of through() is what serialises — a resource shape reaches the client, the meta and links unchanged", () => {
        const page = new LinkedOffsetPage({ items: items(3, 4), page: 2, size: 2, hasNext: true, total: 6 }, offsetUrlBuilder());
        const response = respondWith(page.through((item) => ({ reference: `user-${item.id}` })));

        expect(response.body).toEqual({
            ...page.toJSON(),
            data: [{ reference: "user-3" }, { reference: "user-4" }],
        });
    });

    test("every key is always present and every absence is null — the first and only page of each form", () => {
        const keyset = respondWith(new LinkedPage(
            { items: [], size: 20, nextCursor: null, previousCursor: null },
            { next: null, previous: null }
        )).body as { meta: Record<string, unknown>; links: Record<string, unknown> };
        const numbered = respondWith(new LinkedOffsetPage(
            { items: [], page: 1, size: 20, hasNext: false, total: null },
            offsetUrlBuilder()
        )).body as { meta: Record<string, unknown>; links: Record<string, unknown> };

        expect(Object.keys(keyset.meta).sort()).toEqual(["count", "hasNext", "hasPrevious", "nextCursor", "previousCursor", "size"]);
        expect(Object.keys(keyset.links).sort()).toEqual(["next", "previous"]);
        expect(keyset.meta["nextCursor"]).toBeNull();
        expect(keyset.links["next"]).toBeNull();

        expect(Object.keys(numbered.meta).sort()).toEqual(["count", "from", "hasNext", "hasPrevious", "lastPage", "page", "size", "to", "total"]);
        expect(Object.keys(numbered.links).sort()).toEqual(["first", "last", "next", "previous"]);
        expect(numbered.meta["total"]).toBeNull();
        expect(numbered.meta["from"]).toBeNull();
        expect(numbered.links["last"]).toBeNull();
        expect(numbered.links["first"]).toBe("https://voltis.test/users?size=2&page=1");
    });
});
