import { describe, expect, test } from "bun:test";

import { CursorDirectionError } from "@voltis/modules/Database/Errors/CursorDirectionError";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { Page } from "@voltis/modules/Pagination/Page";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, WALKING_ARCHIVE_COLUMNS, archiveRow, driverResult, idsOf, walkingArchiveTarget } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, posts, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies, withEncryption } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";

/**
 * `paginate()` walks by keyset and mints a cursor for each edge of the
 * page it returned. The invariant this file exists to hold: a cursor
 * is present exactly when its flag is true, in BOTH directions — the
 * single `hasMore` it replaced meant "after" on a forward walk and
 * "before" on a backward one, which no generic pagination component
 * could read without also knowing which way it had walked.
 *
 * All three protections are exercised, because the security refusals
 * live in the two protected ones and nothing else covers them in a
 * suite that runs without a server.
 */

function buildersOver(target: RecordingQueryTarget, protection: CursorProtection = CursorProtection.Plain): QueryBuilderFactory
{
    return new QueryBuilderFactory(
        buildQueryBuilderDependencies(target, {
            container: withEncryption(createTestServiceContainer()),
            paginationSettings: makePaginationSettings({ cursor: protection }),
        })
    );
}

async function captureRejection(work: () => Promise<unknown>): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown as Error;
    }

    throw new Error("expected the page to reject, but it resolved");
}

function requireCursor(cursor: Cursor | null, description: string): Cursor
{
    if (cursor === null)
    {
        throw new Error(`expected ${description}, but the page carried none`);
    }

    return cursor;
}

describe("KeysetPaginator", () => {
    describe("the page it returns", () => {
        test("the first forward page carries its rows and a next cursor", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect(idsOf(page.items)).toEqual([1, 2]);
            expect(page.hasNext).toBe(true);
            expect(page.nextCursor).not.toBeNull();
        });

        test("Regression: the first page has NO previous — it was not reached through a cursor", async () => {
            // A single `hasMore` flag could not say this: it meant
            // "after" walking forward and "before" walking back.
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect(page.hasPrevious).toBe(false);
            expect(page.previousCursor).toBeNull();
        });

        test("a page reached through a cursor HAS a previous, because the page it came from existed", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const second = await builders.from(archive).orderBy(archive.id.asc())
                .paginate({ size: 2, after: requireCursor(first.nextCursor, "a next cursor on the first page") });

            expect(idsOf(second.items)).toEqual([3, 4]);
            expect(second.hasPrevious).toBe(true);
            expect(second.previousCursor).not.toBeNull();
        });

        test("the invariant holds on every page: a cursor is present exactly when its flag is true", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const second = await builders.from(archive).orderBy(archive.id.asc())
                .paginate({ size: 2, after: requireCursor(first.nextCursor, "a next cursor") });

            for (const page of [first, second])
            {
                expect(page.nextCursor !== null).toBe(page.hasNext);
                expect(page.previousCursor !== null).toBe(page.hasPrevious);
            }
        });

        test("a page over rows that all fit carries no next cursor", async () => {
            const builders = buildersOver(walkingArchiveTarget({ ids: [1, 2] }));
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 5 });

            expect(page.hasNext).toBe(false);
            expect(page.nextCursor).toBeNull();
        });

        test("an empty first page carries neither cursor — there is no page on either side", async () => {
            const builders = buildersOver(walkingArchiveTarget({ ids: [] }));
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect(page.items).toEqual([]);
            expect(page.hasNext).toBe(false);
            expect(page.hasPrevious).toBe(false);
        });

        test("the rows carry NO hidden keyset cell", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 1 });

            expect(Object.keys(page.items[0])).toEqual(["id", "email", "plan", "createdAt", "teamId"]);
        });

        test("the page is an instance of Page — size is the size that was asked for and count the rows on it", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect(page).toBeInstanceOf(Page);
            expect(page.size).toBe(2);
            expect(page.count).toBe(2);
            expect(page.isEmpty()).toBe(false);
        });

        test("an empty page through a cursor still constructs — the inclusive cursor back satisfies the class invariant and isEmpty() is true", async () => {
            // The rows beyond the cursor vanished between requests: the
            // page has nothing in the direction walked and an INCLUSIVE
            // cursor back, so `previousCursor !== null` and `hasPrevious`
            // agree by construction even with no rows to stand on.
            const first = await buildersOver(walkingArchiveTarget({ ids: [1, 2, 3] })).from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const vanished = buildersOver(walkingArchiveTarget({ ids: [1, 2] }));
            const page = await vanished.from(archive).orderBy(archive.id.asc())
                .paginate({ size: 2, after: requireCursor(first.nextCursor, "a next cursor on the first page") });

            expect(page).toBeInstanceOf(Page);
            expect(page.isEmpty()).toBe(true);
            expect(page.count).toBe(0);
            expect(page.hasNext).toBe(false);
            expect(page.hasPrevious).toBe(true);
            expect(page.previousCursor).not.toBeNull();
        });
    });

    describe("every protection round-trips", () => {
        test.each([
            [CursorProtection.Plain],
            [CursorProtection.Signed],
            [CursorProtection.Encrypted],
        ])("a %s cursor is minted and read back by the same walk", async (protection) => {
            const builders = buildersOver(walkingArchiveTarget(), protection);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const second = await builders.from(archive).orderBy(archive.id.asc())
                .paginate({ size: 2, after: requireCursor(first.nextCursor, "a next cursor") });

            expect(idsOf(second.items)).toEqual([3, 4]);
        });

        test("a per-call protection overrides the connection's default", async () => {
            const builders = buildersOver(walkingArchiveTarget(), CursorProtection.Plain);
            const signed = await builders.from(archive).orderBy(archive.id.asc())
                .paginate({ size: 2, cursor: CursorProtection.Signed });

            expect(requireCursor(signed.nextCursor, "a signed cursor")).toStartWith("vs1.");
        });

        test("a PLAIN cursor is inspectable, while an encrypted one is not", async () => {
            const plainBuilders = buildersOver(walkingArchiveTarget(), CursorProtection.Plain);
            const encryptedBuilders = buildersOver(walkingArchiveTarget(), CursorProtection.Encrypted);

            const plainToken = requireCursor(
                (await plainBuilders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor,
                "a plain cursor"
            );
            const encryptedToken = requireCursor(
                (await encryptedBuilders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor,
                "an encrypted cursor"
            );

            expect(Buffer.from(plainToken, "base64url").toString("utf8")).toContain("\"version\":1");
            expect(encryptedToken).not.toContain("version");
        });
    });

    describe("cursors a walk must refuse", () => {
        test.each([
            [CursorProtection.Plain],
            [CursorProtection.Signed],
            [CursorProtection.Encrypted],
        ])("a garbage token under %s is one detail-free InvalidCursorError", async (protection) => {
            const builders = buildersOver(walkingArchiveTarget(), protection);
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: "not-a-cursor" as Cursor })
            );

            expect(error).toBeInstanceOf(InvalidCursorError);
            expect(error.cause).toBeUndefined();
        });

        test("a token minted for a DIFFERENT query shape is refused", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const minted = requireCursor(
                (await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor,
                "a next cursor"
            );

            const error = await captureRejection(() =>
                builders.from(archive).where(archive.plan.eq("pro")).orderBy(archive.id.asc()).paginate({ size: 2, after: minted })
            );

            expect(error).toBeInstanceOf(InvalidCursorError);
        });

        test("Regression: a token minted under one SCOPE is refused under another, and under none", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const tenantCursor = requireCursor(
                (await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, scope: "tenant-a" })).nextCursor,
                "a scoped cursor"
            );

            const otherTenant = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: tenantCursor, scope: "tenant-b" })
            );
            const unscoped = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: tenantCursor })
            );

            expect(otherTenant).toBeInstanceOf(InvalidCursorError);
            expect(unscoped).toBeInstanceOf(InvalidCursorError);
        });

        test("Regression: a nextCursor passed as `before` is refused as CursorDirectionError — the direction is load-bearing, and both directions are carried", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const forward = requireCursor(
                (await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor,
                "a next cursor"
            );

            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, before: forward })
            );

            // The subclass, not merely the family: a `QueryBuildError`
            // assertion alone would stay green with a false class.
            expect(error).toBeInstanceOf(CursorDirectionError);
            expect(error).toBeInstanceOf(QueryBuildError);
            expect((error as CursorDirectionError).givenAs).toBe("before");
            expect((error as CursorDirectionError).mintedAs).toBe("after");
            expect(error.message).toContain("was minted as a nextCursor");
            expect(error.message).toContain("pass it as after");
        });

        test("the mirror: a previousCursor passed as `after` is refused naming the previous cursor", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const second = await builders.from(archive).orderBy(archive.id.asc()).paginate({
                size: 2,
                after: requireCursor(first.nextCursor, "a next cursor"),
            });
            const backward = requireCursor(second.previousCursor, "a previous cursor");

            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: backward })
            );

            expect(error).toBeInstanceOf(CursorDirectionError);
            expect((error as CursorDirectionError).givenAs).toBe("after");
            expect((error as CursorDirectionError).mintedAs).toBe("before");
            expect(error.message).toContain("was minted as a previousCursor");
            expect(error.message).toContain("pass it as before");
        });

        test("an invalid cursor is refused BEFORE any statement executes", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);

            await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: "not-a-cursor" as Cursor })
            );

            expect(target.executedStatements).toHaveLength(0);
        });

        test("both cursors at once is refused — a page is walked in one direction", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });
            const cursor = requireCursor(first.nextCursor, "a next cursor");

            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: cursor, before: cursor })
            );

            expect(error.message).toContain("paginate() takes after or before, never both");
        });
    });

    describe("what a keyset walk refuses about the QUERY, before it reads a token", () => {
        test("Regression: the walk is judged on its SHAPE first, so a bad query fails on the query, not on the token", async () => {
            // Judging the token first would answer "invalid cursor" for
            // a query that could never be walked at all.
            const builders = buildersOver(walkingArchiveTarget());
            const distinct = builders.from(archive).select(archive.plan).distinct();

            const error = await captureRejection(() =>
                (distinct as never as { paginate(options: unknown): Promise<unknown> })
                    .paginate({ size: 2, after: "not-a-cursor" })
            );

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain("cannot walk a distinct query");
        });

        test("Regression: a DISTINCT query is refused — the hidden keyset columns change what it collapses", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const distinct = builders.from(archive).select(archive.plan).distinct();
            const error = await captureRejection(() =>
                (distinct as never as { paginate(options: unknown): Promise<unknown> }).paginate({ size: 2 })
            );

            expect(error.message).toContain("paginate() cannot walk a distinct query");
            expect(error.message).toContain("de-duplicate inside a named query and walk over that");
        });

        test("an ordering that can be NULL is refused, naming the join shape as well as the declaration", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const error = await captureRejection(() =>
                builders.from(users).orderBy(users.name.asc()).paginate({ size: 2 })
            );

            expect(error.message).toContain("paginate() needs an ordering that can never be NULL");
            expect(error.message).toContain("of a source no outer join makes nullable");
        });

        test("a walk with NO ordering over a source that has no primary key to fall back on is refused, naming both ways out", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const recent = builders.from(archive).select(archive.id).as("recent");
            const error = await captureRejection(() => builders.from(recent as never).paginate({ size: 2 }));

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain("paginate() needs an ordering: order the query, or paginate a table source with a primary key");
        });

        test("a limit the walker owns is refused on the query", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).limit(5).paginate({ size: 2 })
            );

            expect(error.message).toContain("paginate() owns the query's limit and offset");
        });

        test("Regression: a PLAIN token edited to the wrong cell count is a bad token like any other — one detail-free InvalidCursorError, and no statement runs", async () => {
            // The fingerprint matches (same query), so the codec accepts
            // the token and the walk itself notices the extra cell. The
            // answer used to be a query-build error naming what was
            // wrong — a 500 where every other bad token is a 400, and a
            // hint the protected modes exist to withhold.
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const minted = requireCursor((await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor, "a next cursor");
            const payload = JSON.parse(Buffer.from(minted, "base64url").toString("utf8")) as { cells: unknown[] };
            const widened = Buffer.from(JSON.stringify({ ...payload, cells: [...payload.cells, ...payload.cells] })).toString("base64url") as Cursor;
            const statementsBefore = target.executedStatements.length;

            const error = await captureRejection(() => builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: widened }));

            expect(error).toBeInstanceOf(InvalidCursorError);
            expect((error as InvalidCursorError).code).toBe("database-cursor-invalid");
            expect(error.cause).toBeUndefined();
            expect(error.message).not.toContain("different number");
            expect(target.executedStatements).toHaveLength(statementsBefore);
        });

        test("Regression: a PLAIN token edited to carry a lone surrogate is a bad token like any other — InvalidCursorError, never a statement sent a byte short", async () => {
            // A JSON escape puts a lone surrogate into a decoded cell with
            // no invalid bytes in the token itself. Bound, the driver sent
            // it a byte short: the walk resumed from another boundary.
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const minted = requireCursor((await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 })).nextCursor, "a next cursor");
            const payload = JSON.parse(Buffer.from(minted, "base64url").toString("utf8")) as { cells: unknown[] };
            const edited = Buffer.from(JSON.stringify({ ...payload, cells: ["7\uD800", ...payload.cells.slice(1)] })).toString("base64url") as Cursor;
            const statementsBefore = target.executedStatements.length;

            expect(Buffer.from(edited, "base64url").toString("utf8")).toContain("\\ud800");

            const error = await captureRejection(() => builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: edited }));

            expect(error).toBeInstanceOf(InvalidCursorError);
            expect(error.cause).toBeUndefined();
            expect(target.executedStatements).toHaveLength(statementsBefore);
        });

        test("a scope that is not a non-empty string is refused", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, scope: "" })
            );

            expect(error.message).toContain("scope takes a non-empty string");
        });
    });

    describe("paginateByOffset()", () => {
        test("answers a page carrying its own number and size", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2 });

            expect(page.page).toBe(1);
            expect(page.size).toBe(2);
        });

        test("hasPrevious comes from the page NUMBER, not from a cursor", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2 });

            expect(first.hasPrevious).toBe(false);
        });

        test("total is null unless it was asked for — absence is stated, never guessed", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2 });

            expect(page.total).toBeNull();
        });

        test("withTotal takes a boolean — a truthy string is refused rather than read as yes", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2, withTotal: "yes" as never })
            );

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain("withTotal takes a boolean — received yes");
        });

        test("a page whose offset lies past the safe-integer ceiling is refused — page and size are each safe, their product is not", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 2 ** 40, size: 2 ** 20 })
            );

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain(`page ${2 ** 40} at size ${2 ** 20} lies past the safe-integer offset ceiling`);
        });

        test("the ceiling judges the window's END, page × size — a safe offset with an unsafe end is refused before any statement", async () => {
            // `(page - 1) × size` is 2^53 - 2, a safe integer; `page × size`
            // is 2^53, which is not — and `to` would be that number.
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const error = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 2 ** 52, size: 2 })
            );

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain(`page ${2 ** 52} at size 2 lies past the safe-integer offset ceiling`);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("a window that ends exactly at the safe-integer ceiling is legal and runs its one statement", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc())
                .paginateByOffset({ page: Number.MAX_SAFE_INTEGER, size: 1 });

            expect(page.page).toBe(Number.MAX_SAFE_INTEGER);
            expect(page.isEmpty()).toBe(true);
            expect(target.executedStatements).toHaveLength(1);
        });

        test("Regression: it walks a NULLABLE ordering, which the keyset rule would have refused", async () => {
            // The offset page needs a deterministic ordering, never a
            // NULL-free one: it compares no rows to each other, so the
            // keyset-only refusal was closing the very escape hatch the
            // offset path exists to be.
            const target = new RecordingQueryTarget();

            target.scriptDefaultResult(driverResult([], []));

            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies(target));

            await builders.from(users).orderBy(users.name.asc()).paginateByOffset({ page: 1, size: 2 });

            expect(target.executedStatements).toHaveLength(1);
        });

        test("Regression: the join-shape refusals do NOT reach it — an offset page compares no rows", async () => {
            const target = new RecordingQueryTarget();

            target.scriptDefaultResult(driverResult([], []));

            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies(target));
            const joined = builders.from(posts).fullJoin(users, posts.userId.eq(users.id as never)).select(posts.id, posts.title);

            await joined.orderBy(posts.id.asc()).paginateByOffset({ page: 1, size: 2 });

            expect(target.executedStatements).toHaveLength(1);
        });

        test("the offset page is an OffsetPage — page 2 of size 2 with total 6 reports lastPage 3, from 3 and to 4", async () => {
            // Two statements, in order: the window (limit 3 offset 2 —
            // three rows back, so the over-fetch answers hasNext) and
            // the count the total was asked for.
            const target = new RecordingQueryTarget();

            target.scriptSequence(
                driverResult([3, 4, 5].map(archiveRow), WALKING_ARCHIVE_COLUMNS),
                driverResult([{ count: "6" }], ["count"])
            );

            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies(target));
            const page = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 2, size: 2, withTotal: true });

            expect(page).toBeInstanceOf(OffsetPage);
            expect(idsOf(page.items)).toEqual([3, 4]);
            expect(page.total).toBe(6);
            expect(page.lastPage).toBe(3);
            expect(page.from).toBe(3);
            expect(page.to).toBe(4);
            expect(page.hasNext).toBe(true);
            expect(page.hasPrevious).toBe(true);
        });
    });

    // Each query here is a select over archive headed by an update, so
    // every statement it sends carries the write.
    describe("a query whose with clause writes", () => {
        function writesSent(target: RecordingQueryTarget): number
        {
            return target.executedStatements.filter((execution) => execution.statement.text.includes('update "users"')).length;
        }

        test("paginateByOffset() with withTotal is refused before any SQL — the page and its total would each run the write", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const moved = builders.update(users).set({ name: "renamed" }).where(users.id.eq(1)).returning(users.id).as("moved");
            const error = await captureRejection(() =>
                builders.with(moved).from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2, withTotal: true })
            );

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain(
                "paginateByOffset() with withTotal runs the query twice, once for the page and once for its total, so the " +
                "write in its with clause would run twice — run the write on its own first, with execute() or returning(), " +
                "or leave withTotal off"
            );
            expect(target.executedStatements).toHaveLength(0);
        });

        test("paginateByOffset() without a total sends the write once, in its one statement", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const moved = builders.update(users).set({ name: "renamed" }).where(users.id.eq(1)).returning(users.id).as("moved");

            await builders.with(moved).from(archive).orderBy(archive.id.asc()).paginateByOffset({ page: 1, size: 2 });

            expect([target.executedStatements.length, writesSent(target)]).toEqual([1, 1]);
        });

        test("paginate() sends the write once, in its one statement", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const moved = builders.update(users).set({ name: "renamed" }).where(users.id.eq(1)).returning(users.id).as("moved");

            await builders.with(moved).from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect([target.executedStatements.length, writesSent(target)]).toEqual([1, 1]);
        });
    });
});
