import { describe, expect, test } from "bun:test";

import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import { PageInvariantError } from "#voltis/modules/Pagination/Errors/PageInvariantError";

/**
 * The numbered page as a value: the facts it derives from its fields
 * (`hasPrevious`, `lastPage`, `from`, `to`), what it refuses, and how
 * it serialises. The paginator that builds pages from real rows is
 * covered beside it; this file pins the class itself.
 */

type Item = { readonly id: number };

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
    ["a numeric string", "1"],
];

describe("OffsetPage", () => {
    describe("what a page carries", () => {
        test("carries its items, page, size, hasNext and total as constructed; count is the number of items", () => {
            const page = new OffsetPage({ items: items(41, 42), page: 3, size: 20, hasNext: true, total: 143 });

            expect(page.items).toEqual(items(41, 42));
            expect(page.page).toBe(3);
            expect(page.size).toBe(20);
            expect(page.hasNext).toBe(true);
            expect(page.total).toBe(143);
            expect(page.count).toBe(2);
            expect(page.isEmpty()).toBe(false);
        });

        test("an empty page: count 0, isEmpty() true", () => {
            const page = new OffsetPage({ items: [], page: 1, size: 20, hasNext: false, total: null });

            expect(page.count).toBe(0);
            expect(page.isEmpty()).toBe(true);
        });
    });

    describe("hasPrevious is derived from the page number", () => {
        test("page 1 has no previous; page 2 does", () => {
            expect(new OffsetPage({ items: [], page: 1, size: 20, hasNext: false, total: null }).hasPrevious).toBe(false);
            expect(new OffsetPage({ items: [], page: 2, size: 20, hasNext: false, total: null }).hasPrevious).toBe(true);
        });
    });

    describe("hasNext is carried as given — the over-fetch's answer, never corrected from the total", () => {
        test("a page whose total says it is the last page still reports the hasNext it was built with", () => {
            // The count and the page are two statements at two moments;
            // under concurrent writes they may disagree, and the class
            // reports both facts as they were observed.
            const page = new OffsetPage({ items: items(1, 2), page: 1, size: 2, hasNext: true, total: 2 });

            expect(page.hasNext).toBe(true);
            expect(page.lastPage).toBe(1);
        });
    });

    describe("lastPage is derived from the total", () => {
        test("null when no total was asked for", () => {
            expect(new OffsetPage({ items: items(1), page: 1, size: 20, hasNext: false, total: null }).lastPage).toBeNull();
        });

        test.each([
            [41, 20, 3],
            [40, 20, 2],
            [1, 1, 1],
            [143, 20, 8],
        ])("total %d at size %d → lastPage %d — the ceiling of total over size", (total, size, lastPage) => {
            expect(new OffsetPage({ items: [], page: 1, size, hasNext: false, total }).lastPage).toBe(lastPage);
        });

        test("an empty set still has a first page — total 0 gives lastPage 1, never 0", () => {
            expect(new OffsetPage({ items: [], page: 1, size: 20, hasNext: false, total: 0 }).lastPage).toBe(1);
        });
    });

    describe("from and to — the 1-based positions of the first and last row on the page", () => {
        test("page 3 of size 20 with a full page runs 41 to 60", () => {
            const page = new OffsetPage({ items: items(...Array.from({ length: 20 }, (_, index) => 41 + index)), page: 3, size: 20, hasNext: true, total: null });

            expect(page.from).toBe(41);
            expect(page.to).toBe(60);
        });

        test("a partial last page runs from its first position to its last row — 41 to 45 for five rows", () => {
            const page = new OffsetPage({ items: items(41, 42, 43, 44, 45), page: 3, size: 20, hasNext: false, total: 45 });

            expect(page.from).toBe(41);
            expect(page.to).toBe(45);
        });

        test("the first page starts at 1", () => {
            expect(new OffsetPage({ items: items(1), page: 1, size: 20, hasNext: false, total: null }).from).toBe(1);
        });

        test("an empty page has neither — null is a stated absence, never position 0", () => {
            const page = new OffsetPage({ items: [], page: 9, size: 20, hasNext: false, total: 0 });

            expect(page.from).toBeNull();
            expect(page.to).toBeNull();
        });
    });

    describe("what a page refuses at construction", () => {
        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s as the page number is refused naming page", (_, page) => {
            const failure = captureInvariantError(() => new OffsetPage({ items: [], page: page as never, size: 1, hasNext: false, total: null }));

            expect(failure.message).toContain("page takes a positive safe integer — received");
        });

        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s as the size is refused naming size", (_, size) => {
            const failure = captureInvariantError(() => new OffsetPage({ items: [], page: 1, size: size as never, hasNext: false, total: null }));

            expect(failure.message).toContain("size takes a positive safe integer — received");
        });

        test.each([
            ["a negative number", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a numeric string", "4"],
            ["undefined", undefined],
        ] as const)("%s as the total is refused naming total", (_, total) => {
            const failure = captureInvariantError(() => new OffsetPage({ items: [], page: 1, size: 1, hasNext: false, total: total as never }));

            expect(failure.message).toContain("total takes null or a non-negative safe integer — received");
        });

        test("null and zero are legal totals — absence and an empty set are both honest answers", () => {
            expect(() => new OffsetPage({ items: [], page: 1, size: 1, hasNext: false, total: null })).not.toThrow();
            expect(() => new OffsetPage({ items: [], page: 1, size: 1, hasNext: false, total: 0 })).not.toThrow();
        });

        test("a non-boolean hasNext is refused rather than read as truthy", () => {
            const failure = captureInvariantError(() => new OffsetPage({ items: [], page: 1, size: 1, hasNext: "yes" as never, total: null }));

            expect(failure.message).toContain("hasNext takes a boolean — received 'yes'");
        });

        test("more items than the size allows is refused", () => {
            const failure = captureInvariantError(() => new OffsetPage({ items: items(1, 2, 3), page: 1, size: 2, hasNext: false, total: null }));

            expect(failure.message).toBe("A page cannot be built: a page of size 2 cannot hold 3 items");
        });

        test("a non-array in place of the items is refused naming items", () => {
            const failure = captureInvariantError(() => new OffsetPage({ items: "rows" as never, page: 1, size: 1, hasNext: false, total: null }));

            expect(failure.message).toContain("items takes an array — received");
        });

        test("a window whose end lies past the safe-integer ceiling is refused — from and to could not be computed honestly", () => {
            // page and size are each safe; page × size is 2^54 and is not.
            const failure = captureInvariantError(() => new OffsetPage({ items: [], page: 2 ** 52, size: 4, hasNext: false, total: null }));

            expect(failure.message).toContain(`page ${2 ** 52} at size 4 lies past the safe-integer ceiling`);
        });

        test("a window that ends exactly at the safe-integer ceiling is legal", () => {
            expect(() => new OffsetPage({ items: [], page: Number.MAX_SAFE_INTEGER, size: 1, hasNext: false, total: null })).not.toThrow();
        });
    });

    describe("through(mapper)", () => {
        test("maps the rows and keeps page, size, hasNext and total — from and to are unchanged", () => {
            const original = new OffsetPage({ items: items(41, 42), page: 3, size: 20, hasNext: true, total: 143 });
            const mapped = original.through((item, index) => `${index}:${item.id}`);

            expect(mapped).toBeInstanceOf(OffsetPage);
            expect(mapped).not.toBe(original);
            expect(mapped.items).toEqual(["0:41", "1:42"]);
            expect(mapped.page).toBe(3);
            expect(mapped.size).toBe(20);
            expect(mapped.hasNext).toBe(true);
            expect(mapped.total).toBe(143);
            expect(mapped.lastPage).toBe(8);
            expect(mapped.from).toBe(41);
            expect(mapped.to).toBe(42);
            expect(original.items).toEqual(items(41, 42));
        });
    });

    describe("toJSON() — the { data, meta } envelope", () => {
        test("is exactly data plus the nine meta facts", () => {
            const page = new OffsetPage({ items: items(41, 42), page: 3, size: 20, hasNext: true, total: 143 });

            expect(page.toJSON()).toEqual({
                data: items(41, 42),
                meta: { page: 3, size: 20, count: 2, total: 143, lastPage: 8, from: 41, to: 42, hasNext: true, hasPrevious: true },
            });
        });

        test("JSON.stringify(page) serialises through toJSON, with every absence as null rather than a missing key", () => {
            const parsed = JSON.parse(JSON.stringify(new OffsetPage({ items: [], page: 1, size: 20, hasNext: false, total: null }))) as {
                meta: Record<string, unknown>;
            };

            expect(Object.keys(parsed.meta).sort()).toEqual(["count", "from", "hasNext", "hasPrevious", "lastPage", "page", "size", "to", "total"]);
            expect(parsed.meta["total"]).toBeNull();
            expect(parsed.meta["lastPage"]).toBeNull();
            expect(parsed.meta["from"]).toBeNull();
            expect(parsed.meta["to"]).toBeNull();
        });
    });
});
