import { describe, expect, test } from "bun:test";

import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { KeysetPageUrlBuilder } from "@voltis/modules/Pagination/Links/KeysetPageUrlBuilder";
import type { PageLinkOptions } from "@voltis/modules/Pagination/Links/Types/PageLinkOptions";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";
import { testRequest, testRequestBehindTrustedProxy } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The links that continue a keyset walk: which parameter each direction
 * writes, which it removes, what the request's query contributes, and
 * how the parameter names and link options reach the link.
 */

type KeysetParameterNames = Pick<PaginationParameterNames, "size" | "after" | "before">;

const DEFAULT_NAMES: KeysetParameterNames = { size: "size", after: "after", before: "before" };
const NEXT = "next-token" as Cursor;
const PREVIOUS = "previous-token" as Cursor;

function builderFor(url: string, parameterNames: KeysetParameterNames = DEFAULT_NAMES, options: PageLinkOptions = {}): KeysetPageUrlBuilder
{
    return new KeysetPageUrlBuilder(testRequest(new Request(url)), parameterNames, options);
}

describe("KeysetPageUrlBuilder", () => {
    describe("a page is walked in one direction", () => {
        test("the next link sets after and removes the before the client arrived by", () => {
            expect(builderFor("https://voltis.test/users?before=B&size=2").nextUrl(NEXT))
                .toBe("https://voltis.test/users?size=2&after=next-token");
        });

        test("the previous link sets before and removes the after the client arrived by", () => {
            expect(builderFor("https://voltis.test/users?after=A&size=2").previousUrl(PREVIOUS))
                .toBe("https://voltis.test/users?size=2&before=previous-token");
        });

        test("an existing after is replaced by the next link, never duplicated", () => {
            expect(builderFor("https://voltis.test/users?after=OLD&size=2").nextUrl(NEXT))
                .toBe("https://voltis.test/users?size=2&after=next-token");
        });
    });

    describe("everything else in the request's query is carried", () => {
        test("filters and the size survive, in their order", () => {
            expect(builderFor("https://voltis.test/users?status=active&size=2&sort=name").nextUrl(NEXT))
                .toBe("https://voltis.test/users?status=active&size=2&sort=name&after=next-token");
        });

        test("a request that named no size yields a link that names none — the default applies again", () => {
            expect(builderFor("https://voltis.test/users").nextUrl(NEXT))
                .toBe("https://voltis.test/users?after=next-token");
        });
    });

    describe("linksFor(cursors)", () => {
        test("a link exists exactly where a cursor does", () => {
            const builder = builderFor("https://voltis.test/users");

            expect(builder.linksFor({ nextCursor: NEXT, previousCursor: null })).toEqual({
                next: "https://voltis.test/users?after=next-token",
                previous: null,
            });
            expect(builder.linksFor({ nextCursor: null, previousCursor: PREVIOUS })).toEqual({
                next: null,
                previous: "https://voltis.test/users?before=previous-token",
            });
            expect(builder.linksFor({ nextCursor: null, previousCursor: null })).toEqual({ next: null, previous: null });
        });

        test("both links of a middle page drop the cursor the client arrived by", () => {
            const links = builderFor("https://voltis.test/users?after=A&size=2").linksFor({ nextCursor: NEXT, previousCursor: PREVIOUS });

            expect(links.next).toBe("https://voltis.test/users?size=2&after=next-token");
            expect(links.previous).toBe("https://voltis.test/users?size=2&before=previous-token");
        });
    });

    describe("renamed parameters", () => {
        const RENAMED: KeysetParameterNames = { size: "size", after: "cursor", before: "backCursor" };

        test("links are written with the given names", () => {
            expect(builderFor("https://voltis.test/users?backCursor=B", RENAMED).nextUrl(NEXT))
                .toBe("https://voltis.test/users?cursor=next-token");
        });

        test("under a rename the default names are ordinary query keys and are carried", () => {
            expect(builderFor("https://voltis.test/users?after=X", RENAMED).nextUrl(NEXT))
                .toBe("https://voltis.test/users?after=X&cursor=next-token");
        });
    });

    describe("behind a trusted proxy", () => {
        test("the forwarded origin and prefix reach the link", () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/users?size=2", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/api" },
            }));

            expect(new KeysetPageUrlBuilder(request, DEFAULT_NAMES).nextUrl(NEXT))
                .toBe("https://api.example.com/api/users?size=2&after=next-token");
        });
    });

    describe("cursor encoding", () => {
        test("a cursor carrying '&', '=', '#', a space and an emoji is percent-encoded and decodes back to the same token", () => {
            const cursor = "a&b=c#d e \u{1F642}" as Cursor;
            const link = builderFor("https://voltis.test/users").nextUrl(cursor);

            expect(link).toBe("https://voltis.test/users?after=a%26b%3Dc%23d+e+%F0%9F%99%82");
            expect(new URL(link).searchParams.get("after")).toBe(cursor);
        });
    });

    describe("link options", () => {
        test("links.query is written beneath the page parameters", () => {
            expect(builderFor("https://voltis.test/users", DEFAULT_NAMES, { query: { view: "compact" } }).nextUrl(NEXT))
                .toBe("https://voltis.test/users?view=compact&after=next-token");
        });

        test.each(["size", "after", "before"])("links.query may not name '%s' — a page parameter of the walk", (name) => {
            expect(() => builderFor("https://voltis.test/users", DEFAULT_NAMES, { query: { [name]: "x" } }))
                .toThrow(PaginationOptionError);
        });

        test("links.path and links.fragment reach the link", () => {
            expect(builderFor("https://voltis.test/users", DEFAULT_NAMES, { path: "/v2/users", fragment: "results" }).nextUrl(NEXT))
                .toBe("https://voltis.test/v2/users?after=next-token#results");
        });
    });
});
