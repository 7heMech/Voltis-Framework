import { describe, expect, test } from "bun:test";

import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";

/**
 * The streaming and pagination surfaces. `Page` is public API a client
 * holds tokens from, so its shape is pinned here: the two flags and
 * the two cursors, with the invariant that a cursor is present exactly
 * when its flag is true.
 *
 * The teeth are in `bun run typecheck`.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

declare function pageOf(): ReturnType<ReturnType<typeof builders.from<typeof archive>>["paginate"]>;
declare function offsetPageOf(): ReturnType<ReturnType<typeof builders.from<typeof archive>>["paginateByOffset"]>;

type Page = Awaited<ReturnType<typeof pageOf>>;
type OffsetPage = Awaited<ReturnType<typeof offsetPageOf>>;

type _PageShape = [
    // Regression: the flags are DIRECTION-INDEPENDENT. A single
    // `hasMore` meant "after" on a forward walk and "before" on a
    // backward one, which no generic pagination component could read.
    Expect<Equal<Page["hasNext"], boolean>>,
    Expect<Equal<Page["hasPrevious"], boolean>>,

    // Each cursor is nullable, and its nullability IS the flag.
    Expect<Equal<Page["nextCursor"], Cursor | null>>,
    Expect<Equal<Page["previousCursor"], Cursor | null>>,

    // The page carries exactly these keys — no `hasMore` survives.
    Expect<Equal<keyof Page, "items" | "hasNext" | "hasPrevious" | "nextCursor" | "previousCursor">>,
];

type _OffsetPageShape = [
    Expect<Equal<OffsetPage["hasNext"], boolean>>,
    Expect<Equal<OffsetPage["hasPrevious"], boolean>>,
    Expect<Equal<OffsetPage["page"], number>>,
    Expect<Equal<OffsetPage["size"], number>>,

    // `total` is null unless it was asked for — absence is stated.
    Expect<Equal<OffsetPage["total"], number | null>>,
];

/** Never called: declared so the compiler checks each directive is still an error. */
function paginationNegatives(): void
{
    // @ts-expect-error — size is required: a page has to have one.
    builders.from(archive).paginate({});

    // @ts-expect-error — a cursor is an opaque token, not any string.
    builders.from(archive).paginate({ size: 10, after: "not-a-cursor" });

    // @ts-expect-error — the protection is a closed vocabulary.
    builders.from(archive).paginate({ size: 10, cursor: "plaintext" });

    // @ts-expect-error — an offset page needs both its numbers.
    builders.from(archive).paginateByOffset({ page: 1 });

    // @ts-expect-error — batchSize is a number.
    builders.from(archive).stream({ batchSize: "10" });

    // @ts-expect-error — an option the stream does not take.
    builders.from(archive).stream({ nope: 1 });
}

/** Never called: the shapes a caller SHOULD be able to write. */
function paginationPositives(): void
{
    builders.from(archive).paginate({ size: 10 });
    builders.from(archive).paginate({ size: 10, cursor: CursorProtection.Signed, scope: "tenant-a" });
    builders.from(archive).paginateByOffset({ page: 1, size: 10, withTotal: true });

    // idleTimeoutMs takes null for "off", which is not the same as absent.
    builders.from(archive).stream({ batchSize: 100, idleTimeoutMs: null });
    builders.from(archive).stream();

    // chunk takes its size positionally and its options after.
    builders.from(archive).chunk(100);
}

describe("the streaming and pagination shapes", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const pageShape: _PageShape = [true, true, true, true, true];
        const offsetPageShape: _OffsetPageShape = [true, true, true, true, true];

        expect([pageShape, offsetPageShape].flat()).not.toContain(false);
        expect(typeof paginationNegatives).toBe("function");
        expect(typeof paginationPositives).toBe("function");
    });
});
