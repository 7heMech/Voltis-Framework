import { describe, expect, test } from "bun:test";

import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";
import { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import { Page } from "#voltis/modules/Pagination/Page";
import { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import { PaginationRequestReader } from "#voltis/modules/Pagination/Request/PaginationRequestReader";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import { testRequest, testRequestBehindTrustedProxy } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The reader, the settings and the link builders together, through the
 * seam that keeps them apart from any query layer: a request is read,
 * whoever runs the page builds a `Page` / `OffsetPage` from what was
 * read, and `withLinks()` returns the linked page whose URLs are
 * written the way the request was read.
 */

type Item = { readonly id: number };

const reader = new PaginationRequestReader(
    new PaginationSettings({ cursor: CursorProtection.Plain, defaultSize: 20, maxSize: 100, maxLinkWindow: 100 })
);
const NEXT = "next-token" as Cursor;
const PREVIOUS = "previous-token" as Cursor;

function items(...ids: number[]): readonly Item[]
{
    return ids.map((id) => ({ id }));
}

describe("request pagination — reading a request and linking its page", () => {
    test("a keyset page is linked from the request it was read from: the size is carried, the arrival cursor gives way to the page's own", async () => {
        const request = testRequest(new Request("https://voltis.test/users?size=2&after=arrival&status=active"));
        const pageRequest = await reader.readKeyset(request);

        expect(pageRequest.after).toBe("arrival" as Cursor);

        const page = new Page({ items: items(3, 4), size: pageRequest.size, nextCursor: NEXT, previousCursor: PREVIOUS });
        const linked = pageRequest.withLinks(page);

        expect(linked).toBeInstanceOf(LinkedPage);
        expect(linked.size).toBe(2);
        expect(linked.items).toEqual(items(3, 4));
        expect(linked.links.next).toBe("https://voltis.test/users?size=2&status=active&after=next-token");
        expect(linked.links.previous).toBe("https://voltis.test/users?size=2&status=active&before=previous-token");
    });

    test("a renamed parameter is read and written by the same name", async () => {
        const request = testRequest(new Request("https://voltis.test/users?pageSize=2&cursor=arrival"));
        const pageRequest = await reader.readKeyset(request, {
            parameters: { size: "pageSize", after: "cursor", before: "backCursor" },
        });

        expect(pageRequest.size).toBe(2);
        expect(pageRequest.after).toBe("arrival" as Cursor);

        const linked = pageRequest.withLinks(new Page({ items: [], size: 2, nextCursor: NEXT, previousCursor: null }));

        expect(linked.links.next).toBe("https://voltis.test/users?pageSize=2&cursor=next-token");
        expect(linked.links.previous).toBeNull();
    });

    test("the forwarded origin and prefix of the request reach the links", async () => {
        const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users?size=2", {
            headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/api" },
        }));
        const pageRequest = await reader.readKeyset(request);
        const linked = pageRequest.withLinks(new Page({ items: [], size: 2, nextCursor: NEXT, previousCursor: null }));

        expect(linked.links.next).toBe("https://api.example.com/api/users?size=2&after=next-token");
    });

    test("a page whose cursors are null links nowhere — the first and only page", async () => {
        const pageRequest = await reader.readKeyset(testRequest(new Request("https://voltis.test/users")));
        const linked = pageRequest.withLinks(new Page({ items: items(1), size: 20, nextCursor: null, previousCursor: null }));

        expect(linked.links).toEqual({ next: null, previous: null });
    });

    test("link options given to the reader shape every link", async () => {
        const pageRequest = await reader.readKeyset(testRequest(new Request("https://voltis.test/users")), {
            links: { query: { view: "compact" }, fragment: "results" },
        });
        const linked = pageRequest.withLinks(new Page({ items: [], size: 20, nextCursor: NEXT, previousCursor: PREVIOUS }));

        expect(linked.links.next).toBe("https://voltis.test/users?view=compact&after=next-token#results");
        expect(linked.links.previous).toBe("https://voltis.test/users?view=compact&before=previous-token#results");
    });

    test("a numbered page is linked from the request: first / previous / next / last, and url(n) for any page", async () => {
        const request = testRequest(new Request("https://voltis.test/users?page=2&size=2"));
        const pageRequest = await reader.readOffset(request, { withTotal: true });

        expect(pageRequest.page).toBe(2);
        expect(pageRequest.size).toBe(2);
        expect(pageRequest.withTotal).toBe(true);

        const page = new OffsetPage({ items: items(3, 4), page: pageRequest.page, size: pageRequest.size, hasNext: true, total: 6 });
        const linked = pageRequest.withLinks(page);

        expect(linked).toBeInstanceOf(LinkedOffsetPage);
        expect(linked.lastPage).toBe(3);
        expect(linked.links).toEqual({
            first: "https://voltis.test/users?size=2&page=1",
            previous: "https://voltis.test/users?size=2&page=1",
            next: "https://voltis.test/users?size=2&page=3",
            last: "https://voltis.test/users?size=2&page=3",
        });
        expect(linked.url(7)).toBe("https://voltis.test/users?size=2&page=7");
        expect(linked.urlRange(1, 3).map((pageUrl) => pageUrl.page)).toEqual([1, 2, 3]);
    });

    test("a numbered page read without a total links no last page", async () => {
        const pageRequest = await reader.readOffset(testRequest(new Request("https://voltis.test/users?page=2")));
        const linked = pageRequest.withLinks(new OffsetPage({ items: items(21), page: 2, size: 20, hasNext: false, total: null }));

        expect(linked.links.last).toBeNull();
        expect(linked.links.next).toBeNull();
        expect(linked.links.previous).toBe("https://voltis.test/users?page=1");
    });
});
