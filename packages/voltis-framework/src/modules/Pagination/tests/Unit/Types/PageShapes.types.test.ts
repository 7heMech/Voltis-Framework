import { describe, expect, test } from "bun:test";

import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { Page } from "@voltis/modules/Pagination/Page";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { OffsetPageEnvelope } from "@voltis/modules/Pagination/Types/OffsetPageEnvelope";
import type { PageEnvelope } from "@voltis/modules/Pagination/Types/PageEnvelope";

/**
 * The page classes at the type level: the row type flows through the
 * fields, `through()` re-types the page by its mapper, `toJSON()` is
 * the envelope type, and every field is readonly. The teeth are in
 * `bun run typecheck`.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

type Item = { readonly id: number };

const NEXT = "next" as Cursor;

// Never called: `through()` is generic, so its result type is derived
// from a call, not from the method type.
function mappedPage()
{
    return new Page<Item>({ items: [], size: 1, nextCursor: null, previousCursor: null }).through((item) => item.id);
}

function mappedOffsetPage()
{
    return new OffsetPage<Item>({ items: [], page: 1, size: 1, hasNext: false, total: null }).through((item) => String(item.id));
}

type _PageShape = [
    Expect<Equal<Page<Item>["items"], readonly Item[]>>,
    Expect<Equal<Page<Item>["size"], number>>,
    Expect<Equal<Page<Item>["count"], number>>,
    Expect<Equal<Page<Item>["hasNext"], boolean>>,
    Expect<Equal<Page<Item>["hasPrevious"], boolean>>,
    Expect<Equal<Page<Item>["nextCursor"], Cursor | null>>,
    Expect<Equal<Page<Item>["previousCursor"], Cursor | null>>,
    Expect<Equal<ReturnType<typeof mappedPage>, Page<number>>>,
    Expect<Equal<ReturnType<Page<Item>["toJSON"]>, PageEnvelope<Item>>>,
];

type _OffsetPageShape = [
    Expect<Equal<OffsetPage<Item>["items"], readonly Item[]>>,
    Expect<Equal<OffsetPage<Item>["page"], number>>,
    Expect<Equal<OffsetPage<Item>["size"], number>>,
    Expect<Equal<OffsetPage<Item>["count"], number>>,
    Expect<Equal<OffsetPage<Item>["total"], number | null>>,
    Expect<Equal<OffsetPage<Item>["lastPage"], number | null>>,
    Expect<Equal<OffsetPage<Item>["from"], number | null>>,
    Expect<Equal<OffsetPage<Item>["to"], number | null>>,
    Expect<Equal<OffsetPage<Item>["hasNext"], boolean>>,
    Expect<Equal<OffsetPage<Item>["hasPrevious"], boolean>>,
    Expect<Equal<ReturnType<typeof mappedOffsetPage>, OffsetPage<string>>>,
    Expect<Equal<ReturnType<OffsetPage<Item>["toJSON"]>, OffsetPageEnvelope<Item>>>,
];

/** Never called: declared so the compiler checks each directive is still an error. */
function pageNegatives(): void
{
    const page = new Page<Item>({ items: [], size: 1, nextCursor: NEXT, previousCursor: null });

    // @ts-expect-error — a page is an immutable value: its flags cannot be reassigned.
    page.hasNext = false;

    // @ts-expect-error — the items are a readonly array.
    page.items.push({ id: 1 });

    // @ts-expect-error — a cursor is an opaque token, not any string.
    new Page<Item>({ items: [], size: 1, nextCursor: "plain", previousCursor: null });

    // @ts-expect-error — the size is required: a page has to have one.
    new Page<Item>({ items: [], nextCursor: null, previousCursor: null });

    const offsetPage = new OffsetPage<Item>({ items: [], page: 1, size: 1, hasNext: false, total: null });

    // @ts-expect-error — the derived facts are readonly too.
    offsetPage.lastPage = 4;

    // @ts-expect-error — total is required, as null when no count was asked for — never omitted.
    new OffsetPage<Item>({ items: [], page: 1, size: 1, hasNext: false });
}

describe("the page class shapes", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const pageShape: _PageShape = [true, true, true, true, true, true, true, true, true];
        const offsetPageShape: _OffsetPageShape = [true, true, true, true, true, true, true, true, true, true, true, true];

        expect([pageShape, offsetPageShape].flat()).not.toContain(false);
        expect(typeof mappedPage).toBe("function");
        expect(typeof mappedOffsetPage).toBe("function");
        expect(typeof pageNegatives).toBe("function");
    });
});
