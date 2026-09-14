import { describe, expect, test } from "bun:test";

import { Page } from "@voltis/modules/Pagination/Page";
import { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";

/**
 * The keyset page as a value: what it carries, what it derives, what
 * it refuses, and how it serialises. The paginator that builds pages
 * from real rows is covered beside it; this file pins the class
 * itself, including construction from values the type system never
 * saw (a hand-rolled paginator, a JSON body) — every refusal is a
 * `PageInvariantError` naming the field.
 */

type Item = { readonly id: number };

const NEXT = "next-cursor" as Cursor;
const PREVIOUS = "previous-cursor" as Cursor;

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

/** Values outside a positive-safe-integer domain. */
const NOT_A_POSITIVE_SAFE_INTEGER: readonly [label: string, value: unknown][] = [
    ["zero", 0],
    ["a negative number", -1],
    ["negative zero", -0],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an integer past the safe range", 2 ** 53],
    ["a numeric string", "10"],
];

describe("Page", () => {
    describe("what a page carries", () => {
        test("carries its items, size and cursors as constructed; count is the number of items and isEmpty() is false", () => {
            const page = new Page({ items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: PREVIOUS });

            expect(page.items).toEqual(items(1, 2));
            expect(page.size).toBe(2);
            expect(page.nextCursor).toBe(NEXT);
            expect(page.previousCursor).toBe(PREVIOUS);
            expect(page.count).toBe(2);
            expect(page.isEmpty()).toBe(false);
        });

        test("an empty page: count 0, isEmpty() true, both flags false, both cursors null", () => {
            const page = new Page({ items: [], size: 20, nextCursor: null, previousCursor: null });

            expect(page.count).toBe(0);
            expect(page.isEmpty()).toBe(true);
            expect(page.hasNext).toBe(false);
            expect(page.hasPrevious).toBe(false);
            expect(page.nextCursor).toBeNull();
            expect(page.previousCursor).toBeNull();
        });

        test("a last page carries fewer rows than its size without complaint", () => {
            const page = new Page({ items: items(9), size: 5, nextCursor: null, previousCursor: PREVIOUS });

            expect(page.count).toBe(1);
            expect(page.size).toBe(5);
        });
    });

    describe("the flags are derived from the cursors — the invariant holds by construction", () => {
        test("a next cursor means hasNext; its absence means the end of the walk", () => {
            expect(new Page({ items: items(1), size: 1, nextCursor: NEXT, previousCursor: null }).hasNext).toBe(true);
            expect(new Page({ items: items(1), size: 1, nextCursor: null, previousCursor: null }).hasNext).toBe(false);
        });

        test("a previous cursor means hasPrevious; the first forward page has none", () => {
            expect(new Page({ items: items(1), size: 1, nextCursor: null, previousCursor: PREVIOUS }).hasPrevious).toBe(true);
            expect(new Page({ items: items(1), size: 1, nextCursor: null, previousCursor: null }).hasPrevious).toBe(false);
        });

        test("an empty page reached through a cursor keeps its inclusive cursor back — nothing to stand on, still a way home", () => {
            const page = new Page({ items: [], size: 2, nextCursor: null, previousCursor: PREVIOUS });

            expect(page.isEmpty()).toBe(true);
            expect(page.hasPrevious).toBe(true);
            expect(page.hasNext).toBe(false);
        });
    });

    describe("what a page refuses at construction", () => {
        test("more items than the size allows — the over-fetch must be trimmed before a page is built", () => {
            const failure = captureInvariantError(() => new Page({ items: items(1, 2, 3), size: 2, nextCursor: null, previousCursor: null }));

            expect(failure.message).toBe("A page cannot be built: a page of size 2 cannot hold 3 items");
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s as the size is refused naming size", (_, size) => {
            const failure = captureInvariantError(() => new Page({ items: [], size: size as never, nextCursor: null, previousCursor: null }));

            expect(failure.message).toContain("size takes a positive safe integer — received");
        });

        test.each([
            ["null", null],
            ["a string", "a,b"],
            ["an array-like object", { length: 1 }],
        ] as const)("%s in place of the items is refused naming items", (_, value) => {
            const failure = captureInvariantError(() => new Page({ items: value as never, size: 1, nextCursor: null, previousCursor: null }));

            expect(failure.message).toContain("items takes an array — received");
        });

        test.each([
            ["a number", 1],
            ["undefined", undefined],
            ["an object", {}],
        ] as const)("%s in place of a cursor is refused naming the cursor field", (_, value) => {
            const nextFailure = captureInvariantError(() => new Page({ items: [], size: 1, nextCursor: value as never, previousCursor: null }));
            const previousFailure = captureInvariantError(() => new Page({ items: [], size: 1, nextCursor: null, previousCursor: value as never }));

            expect(nextFailure.message).toContain("nextCursor takes a cursor or null — received");
            expect(previousFailure.message).toContain("previousCursor takes a cursor or null — received");
        });

        test("every refusal is a PageInvariantError with the stable code", () => {
            const failure = captureInvariantError(() => new Page({ items: [], size: 0, nextCursor: null, previousCursor: null }));

            expect(failure.code).toBe("pagination-page-invariant");
        });
    });

    describe("through(mapper)", () => {
        test("maps every item in order and hands back a NEW page with identical size and cursors — the original is untouched", () => {
            const original = new Page({ items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: PREVIOUS });
            const mapped = original.through((item) => `item-${item.id}`);

            expect(mapped).toBeInstanceOf(Page);
            expect(mapped).not.toBe(original);
            expect(mapped.items).toEqual(["item-1", "item-2"]);
            expect(mapped.size).toBe(2);
            expect(mapped.nextCursor).toBe(NEXT);
            expect(mapped.previousCursor).toBe(PREVIOUS);
            expect(mapped.hasNext).toBe(true);
            expect(original.items).toEqual(items(1, 2));
        });

        test("the mapper receives the item and its index", () => {
            const page = new Page({ items: items(7, 8), size: 2, nextCursor: null, previousCursor: null });
            const mapped = page.through((item, index) => `${index}:${item.id}`);

            expect(mapped.items).toEqual(["0:7", "1:8"]);
        });

        test("an empty page maps without calling the mapper", () => {
            const page = new Page({ items: [], size: 2, nextCursor: null, previousCursor: null });
            let callCount = 0;
            const mapped = page.through(() => {
                callCount += 1;

                return "never";
            });

            expect(callCount).toBe(0);
            expect(mapped.isEmpty()).toBe(true);
        });

        test("a throwing mapper propagates — nothing is swallowed", () => {
            const page = new Page({ items: items(1), size: 1, nextCursor: null, previousCursor: null });

            expect(() => page.through(() => {
                throw new Error("mapper failed");
            })).toThrow("mapper failed");
        });

        test("through() is synchronous — an async mapper yields promises as items, it is never awaited", () => {
            const page = new Page({ items: items(1), size: 1, nextCursor: null, previousCursor: null });
            const mapped = page.through(async (item) => item.id);

            expect(mapped.items[0]).toBeInstanceOf(Promise);
        });
    });

    describe("toJSON() — the { data, meta } envelope", () => {
        test("is exactly data plus the six meta facts", () => {
            const page = new Page({ items: items(1, 2), size: 2, nextCursor: NEXT, previousCursor: null });

            expect(page.toJSON()).toEqual({
                data: items(1, 2),
                meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: NEXT, previousCursor: null },
            });
        });

        test("JSON.stringify(page) serialises through toJSON — the class's own fields never reach the wire", () => {
            const page = new Page({ items: items(1), size: 1, nextCursor: NEXT, previousCursor: null });

            expect(JSON.stringify(page)).toBe(JSON.stringify(page.toJSON()));
            expect(JSON.parse(JSON.stringify(page))).not.toHaveProperty("items");
        });

        test("absent cursors serialise as JSON null, never as a missing key — a client can rely on every meta key being present", () => {
            const parsed = JSON.parse(JSON.stringify(new Page({ items: [], size: 3, nextCursor: null, previousCursor: null }))) as {
                meta: Record<string, unknown>;
            };

            expect(Object.keys(parsed.meta).sort()).toEqual(["count", "hasNext", "hasPrevious", "nextCursor", "previousCursor", "size"]);
            expect(parsed.meta["nextCursor"]).toBeNull();
            expect(parsed.meta["previousCursor"]).toBeNull();
        });

        test("items serialise through their own toJSON — a value class renders as it chooses", () => {
            class Stamp
            {
                public toJSON(): string
                {
                    return "stamped";
                }
            }

            const page = new Page({ items: [new Stamp()], size: 1, nextCursor: null, previousCursor: null });

            expect(JSON.parse(JSON.stringify(page))).toEqual({
                data: ["stamped"],
                meta: { size: 1, count: 1, hasNext: false, hasPrevious: false, nextCursor: null, previousCursor: null },
            });
        });
    });

    describe("cursors are carried verbatim — validity is the codec's business, not the page's", () => {
        test("a 20 000-character cursor and an emoji cursor survive untouched", () => {
            const long = "x".repeat(20_000) as Cursor;
            const emoji = "\u{1F642}" as Cursor;
            const page = new Page({ items: [], size: 1, nextCursor: long, previousCursor: emoji });

            expect(page.nextCursor).toBe(long);
            expect(page.nextCursor?.length).toBe(20_000);
            expect(page.previousCursor).toBe(emoji);
            expect(page.previousCursor?.length).toBe(2);
        });

        test("an empty-string cursor is a present cursor, not an absence — the flag follows it", () => {
            const page = new Page({ items: [], size: 1, nextCursor: "" as Cursor, previousCursor: null });

            expect(page.hasNext).toBe(true);
        });
    });
});
