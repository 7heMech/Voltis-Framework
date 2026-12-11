import { describe, expect, test } from "bun:test";

import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { PageInvariantError } from "#voltis/modules/Pagination/Errors/PageInvariantError";
import { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import { Page } from "#voltis/modules/Pagination/Page";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";

/**
 * The keyset page that carries its links: the link ⇔ cursor invariant
 * its constructor refuses to break, what `through()` keeps, and the
 * `{ data, meta, links }` envelope it serialises to. The builders that
 * derive the links from a request are pinned beside it; this file pins
 * the class itself.
 */

type Item = { readonly id: number };

const NEXT = "next-token" as Cursor;
const PREVIOUS = "previous-token" as Cursor;
const NEXT_LINK = "https://voltis.test/users?after=next-token";
const PREVIOUS_LINK = "https://voltis.test/users?before=previous-token";

function items(...ids: number[]): readonly Item[]
{
    return ids.map((id) => ({ id }));
}

function captureInvariantError(build: () => unknown): PageInvariantError
{
    try
    {
        build();
    }
    catch (thrown)
    {
        if (thrown instanceof PageInvariantError)
        {
            return thrown;
        }

        throw new Error(`expected a PageInvariantError, received ${String(thrown)}`);
    }

    throw new Error("expected the page to be refused, but it was built");
}

describe("LinkedPage", () => {
    describe("what a linked page carries", () => {
        test("is a Page with its links beside the fields", () => {
            const page = new LinkedPage(
                { items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: PREVIOUS },
                { next: NEXT_LINK, previous: PREVIOUS_LINK }
            );

            expect(page).toBeInstanceOf(Page);
            expect(page.links).toEqual({ next: NEXT_LINK, previous: PREVIOUS_LINK });
            expect(page.items).toEqual(items(1, 2));
            expect(page.count).toBe(2);
            expect(page.hasNext).toBe(true);
            expect(page.hasPrevious).toBe(true);
        });

        test("links is exactly next and previous — an extra key on what was given is dropped", () => {
            const page = new LinkedPage(
                { items: items(1), size: 1, nextCursor: NEXT, previousCursor: null },
                { next: NEXT_LINK, previous: null, rel: "next" } as never
            );

            expect(Object.keys(page.links)).toEqual(["next", "previous"]);
            expect(page.links).toEqual({ next: NEXT_LINK, previous: null });
        });
    });

    describe("a link exists exactly when its cursor does", () => {
        test("a null next link beside a next cursor is refused naming links.next", () => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: NEXT, previousCursor: null },
                { next: null, previous: null }
            ));

            expect(failure.message).toBe(
                "A page cannot be built: links.next takes a URL exactly when nextCursor is present — received null while nextCursor is present"
            );
        });

        test("a next link beside a null next cursor is refused — it would send a client past the end of the walk", () => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: null, previousCursor: null },
                { next: NEXT_LINK, previous: null }
            ));

            expect(failure.message).toBe(
                `A page cannot be built: links.next takes a URL exactly when nextCursor is present — received '${NEXT_LINK}' while nextCursor is null`
            );
        });

        test("a null previous link beside a previous cursor is refused naming links.previous", () => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: null, previousCursor: PREVIOUS },
                { next: null, previous: null }
            ));

            expect(failure.message).toContain("links.previous takes a URL exactly when previousCursor is present — received null while previousCursor is present");
        });

        test("a previous link beside a null previous cursor is refused", () => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: null, previousCursor: null },
                { next: null, previous: PREVIOUS_LINK }
            ));

            expect(failure.message).toContain(`received '${PREVIOUS_LINK}' while previousCursor is null`);
        });

        test("null links beside null cursors are legal on both ends — the first and only page", () => {
            const page = new LinkedPage({ items: items(1), size: 20, nextCursor: null, previousCursor: null }, { next: null, previous: null });

            expect(page.links).toEqual({ next: null, previous: null });
        });

        test.each([
            ["a number", 1],
            ["an object", {}],
            ["an empty string", ""],
        ])("%s in place of a link is refused naming the link", (_, link) => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: NEXT, previousCursor: null },
                { next: link as never, previous: null }
            ));

            expect(failure.message).toContain("links.next takes a URL or null — received");
        });

        test.each([
            ["null", null],
            ["a string", NEXT_LINK],
            ["an array", []],
        ])("%s in place of the links object is refused naming links", (_, links) => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 1, nextCursor: null, previousCursor: null },
                links as never
            ));

            expect(failure.message).toContain("links takes an object with next and previous — received");
        });

        test("the fields are judged before the links — a bad size is refused as a size, whatever the links", () => {
            const failure = captureInvariantError(() => new LinkedPage(
                { items: [], size: 0, nextCursor: null, previousCursor: null },
                null as never
            ));

            expect(failure.message).toContain("size takes a positive safe integer");
        });
    });

    describe("through(mapper)", () => {
        test("maps the rows into a new LinkedPage with the same cursors and the same links", () => {
            const original = new LinkedPage(
                { items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: PREVIOUS },
                { next: NEXT_LINK, previous: PREVIOUS_LINK }
            );
            const mapped = original.through((item, index) => `${index}:${item.id}`);

            expect(mapped).toBeInstanceOf(LinkedPage);
            expect(mapped).not.toBe(original);
            expect(mapped.items).toEqual(["0:1", "1:2"]);
            expect(mapped.size).toBe(2);
            expect(mapped.nextCursor).toBe(NEXT);
            expect(mapped.previousCursor).toBe(PREVIOUS);
            expect(mapped.links).toEqual({ next: NEXT_LINK, previous: PREVIOUS_LINK });
            expect(original.items).toEqual(items(1, 2));
        });
    });

    describe("toJSON() — the { data, meta, links } envelope", () => {
        test("is exactly data, the six meta facts and the two links", () => {
            const page = new LinkedPage(
                { items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: null },
                { next: NEXT_LINK, previous: null }
            );

            expect(page.toJSON()).toEqual({
                data: items(1, 2),
                meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: NEXT, previousCursor: null },
                links: { next: NEXT_LINK, previous: null },
            });
        });

        test("JSON.stringify(page) serialises through toJSON, with a missing link as null rather than a missing key", () => {
            const page = new LinkedPage({ items: [], size: 20, nextCursor: null, previousCursor: null }, { next: null, previous: null });
            const parsed = JSON.parse(JSON.stringify(page)) as { links: Record<string, unknown> };

            expect(JSON.stringify(page)).toBe(JSON.stringify(page.toJSON()));
            expect(Object.keys(parsed.links).sort()).toEqual(["next", "previous"]);
            expect(parsed.links["next"]).toBeNull();
            expect(parsed.links["previous"]).toBeNull();
        });

        test("response.xml(page.toJSON()) serialises the envelope, with an absent link as an empty element", () => {
            const page = new LinkedPage(
                { items: items(1), size: 1, nextCursor: NEXT, previousCursor: null },
                { next: NEXT_LINK, previous: null }
            );

            expect(new HttpResponse().xml(page.toJSON()).body).toBe(
                "<data><id>1</id></data>" +
                "<meta><size>1</size><count>1</count><hasNext>true</hasNext><hasPrevious>false</hasPrevious>" +
                "<nextCursor>next-token</nextCursor><previousCursor/></meta>" +
                `<links><next>${NEXT_LINK}</next><previous/></links>`
            );
        });
    });
});
