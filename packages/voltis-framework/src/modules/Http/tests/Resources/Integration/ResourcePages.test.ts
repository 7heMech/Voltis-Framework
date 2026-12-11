import { describe, expect, test } from "bun:test";

import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { AsyncResourceOutputError } from "#voltis/modules/Http/Resources/Errors/AsyncResourceOutputError";
import { Resource } from "#voltis/modules/Http/Resources/Resource";
import { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import { OffsetPageUrlBuilder } from "#voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import { Page } from "#voltis/modules/Pagination/Page";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * `Resource.page()` over the query builder's real pages: each kind is
 * shaped row by row through its own `through()`, so the result is the
 * same page class, keeping the meta and links the paginator built, and
 * `response.json()` writes the page's own envelope around the shaped
 * rows.
 */

type Post = { readonly id: number; readonly title: string; readonly body: string };

const NEXT_CURSOR = "next-token" as Cursor;
const PREVIOUS_CURSOR = "previous-token" as Cursor;

const rows: readonly Post[] = [
    { id: 3, title: "Third", body: "never sent" },
    { id: 4, title: "Fourth", body: "never sent" },
];

class PostSummaryResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, title: post.title };
    }
}

class HiddenPromisePostResource extends Resource<Post>
{
    public toJson(post: Post): unknown
    {
        return Promise.resolve({ id: post.id });
    }
}

const shapedRows = [{ id: 3, title: "Third" }, { id: 4, title: "Fourth" }];

/** The parsed body `response.json()` writes for a value. */
function writtenBody(value: unknown): unknown
{
    return JSON.parse(String(new HttpResponse().json(value).body)) as unknown;
}

function urlBuilder(): OffsetPageUrlBuilder
{
    return new OffsetPageUrlBuilder(testRequest(new Request("https://voltis.test/posts?size=2")), { page: "page", size: "size" }, 100);
}

describe("Resource.page() over the real page classes", () => {
    test("a keyset Page stays a Page, with its size and cursors, and writes { data, meta } around the shaped rows", () => {
        const page = new Page({ items: rows, size: 2, nextCursor: NEXT_CURSOR, previousCursor: PREVIOUS_CURSOR });

        const shaped = PostSummaryResource.page(page);

        expect(shaped).toBeInstanceOf(Page);
        expect(shaped.items).toEqual(shapedRows);
        expect(writtenBody(shaped)).toEqual({
            data: shapedRows,
            meta: { size: 2, count: 2, hasNext: true, hasPrevious: true, nextCursor: "next-token", previousCursor: "previous-token" },
        });
    });

    test("a LinkedPage keeps its links beside data and meta", () => {
        const links = { next: "https://voltis.test/posts?size=2&after=next-token", previous: null };
        const page = new LinkedPage({ items: rows, size: 2, nextCursor: NEXT_CURSOR, previousCursor: null }, links);

        const shaped = PostSummaryResource.page(page);

        expect(shaped).toBeInstanceOf(LinkedPage);
        expect(writtenBody(shaped)).toEqual({
            data: shapedRows,
            meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: "next-token", previousCursor: null },
            links: links,
        });
    });

    test("an OffsetPage keeps its number, total and positions", () => {
        const page = new OffsetPage({ items: rows, page: 2, size: 2, hasNext: true, total: 6 });

        const shaped = PostSummaryResource.page(page);

        expect(shaped).toBeInstanceOf(OffsetPage);
        expect(writtenBody(shaped)).toEqual({
            data: shapedRows,
            meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
        });
    });

    test("a LinkedOffsetPage keeps its four links and still names the URL of any page", () => {
        const page = new LinkedOffsetPage({ items: rows, page: 2, size: 2, hasNext: true, total: 6 }, urlBuilder());

        const shaped = PostSummaryResource.page(page);

        expect(shaped).toBeInstanceOf(LinkedOffsetPage);
        expect(writtenBody(shaped)).toEqual({
            data: shapedRows,
            meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
            links: {
                first: "https://voltis.test/posts?size=2&page=1",
                previous: "https://voltis.test/posts?size=2&page=1",
                next: "https://voltis.test/posts?size=2&page=3",
                last: "https://voltis.test/posts?size=2&page=3",
            },
        });
        expect(shaped.url(5)).toBe("https://voltis.test/posts?size=2&page=5");
    });

    test("an empty page shapes to an empty page with its meta intact", () => {
        const page = new OffsetPage<Post>({ items: [], page: 1, size: 2, hasNext: false, total: 0 });

        expect(writtenBody(PostSummaryResource.page(page))).toEqual({
            data: [],
            meta: { page: 1, size: 2, count: 0, total: 0, lastPage: 1, from: null, to: null, hasNext: false, hasPrevious: false },
        });
    });

    test("the original page is left as it was: through() builds a new page", () => {
        const page = new Page({ items: rows, size: 2, nextCursor: null, previousCursor: null });

        PostSummaryResource.page(page);

        expect(page.items).toBe(rows);
    });

    test("a toJson() returning a promise is refused inside a real page's through(), so no page of promises is built", () => {
        const page = new Page({ items: rows, size: 2, nextCursor: null, previousCursor: null });

        const refusal = FailureCapture.thrown(() => HiddenPromisePostResource.page(page), AsyncResourceOutputError);

        expect(refusal.resourceName).toBe("HiddenPromisePostResource");
    });
});
