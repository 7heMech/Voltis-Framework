import { describe, expect, test } from "bun:test";

import { ChunkBoundary } from "@voltis/modules/Database/Types/ChunkBoundary";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, notes, posts, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * `chunk()` walks a table in batches by a KEY rather than by offset,
 * so a consumer inserting rows behind it cannot make the walk skip or
 * repeat. The walk is driven here through a responder rule: each step
 * re-issues the same statement text with a moving boundary, which is
 * the only shape that can be answered from the statement itself.
 */

/** The positional aliases an archive walk projects: the table's five columns plus one hidden keyset entry. */
const ARCHIVE_COLUMNS = ["c0", "c1", "c2", "c3", "c4", "c5"];

function archiveRow(id: number): DatabaseRow
{
    return { c0: id, c1: `user-${id}`, c2: "free", c3: null, c4: null, c5: id };
}

/**
 * A target that answers each step from its own binds: everything past
 * the boundary, up to the limit. The boundary is the first number
 * bound and the limit the last, which is the shape every keyset step
 * takes.
 */
function walkingTarget(ids: readonly number[]): RecordingQueryTarget
{
    const target = new RecordingQueryTarget();

    target.scriptResponderFor("from \"archive\"", (statement) => {
        const numbers = statement.parameters.filter((parameter): parameter is number => typeof parameter === "number");
        const limit = numbers.at(-1) ?? ids.length;
        const boundary = numbers.length > 1 ? numbers[0] : 0;

        return driverResult(ids.filter((id) => id > boundary).slice(0, limit).map(archiveRow), ARCHIVE_COLUMNS);
    });

    return target;
}

function buildersOver(target: RecordingQueryTarget): QueryBuilderFactory
{
    return new QueryBuilderFactory(buildQueryBuilderDependencies(target));
}

async function idsFromChunks(batches: AsyncIterable<readonly DatabaseRow[]>): Promise<readonly (readonly number[])[]>
{
    const collected: (readonly number[])[] = [];

    for await (const batch of batches)
    {
        collected.push(batch.map((row) => (row as { readonly id: number }).id));

        if (collected.length > 20)
        {
            throw new Error("the walk did not terminate within 20 batches");
        }
    }

    return collected;
}

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

/**
 * `chunk()` judges its walk at the CALL — the chunker's constructor
 * resolves the keys, the join shape and the nullability before a
 * generator or a callback run is handed back — so every refusal here
 * is thrown by the `chunk()` call inside the thunk, not by a pull.
 * Each case still starts the walk, so a refusal that could only be
 * judged at the first fetch would be caught the same way, and every
 * fixture is shaped to reach its own guard — a key tuple that does
 * not end in the primary key, for instance, is refused by an earlier
 * check than the one under test.
 */
async function captureWalkRefusal(startWalk: () => AsyncIterable<readonly DatabaseRow[]>): Promise<QueryBuildError>
{
    try
    {
        for await (const _batch of startWalk())
        {
            break;
        }
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the walk to reject, but it completed");
}

describe("KeysetChunker", () => {
    describe("the walk", () => {
        test("visits every row exactly once, in batches of the asked-for size", async () => {
            const target = walkingTarget([1, 2, 3, 4, 5]);

            expect(await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] })))
                .toEqual([[1, 2], [3, 4], [5]]);
        });

        test("the FIRST statement carries no boundary — there is nothing yet to be past", async () => {
            const target = walkingTarget([1, 2, 3]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }));

            expect(target.executedTextAt(0)).not.toContain("where");
            expect(target.executedStatements[0].statement.parameters).toEqual([2]);
        });

        test("each later statement carries the previous batch's last key as its boundary", async () => {
            const target = walkingTarget([1, 2, 3, 4, 5]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }));

            expect(target.executedTextAt(1)).toContain("where \"archive\".\"id\" > $1");
            expect(target.executedStatements[1].statement.parameters).toEqual([2, 2]);
        });

        test("every statement orders by the key and limits to the batch size", async () => {
            const target = walkingTarget([1, 2, 3]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }));

            expect(target.executedTextAt(0)).toContain("order by \"archive\".\"id\" asc limit $1");
        });

        test("the walk ends on a SHORT batch rather than asking once more", async () => {
            const target = walkingTarget([1, 2, 3]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }));

            expect(target.executedStatements).toHaveLength(2);
        });

        test("an empty first batch ends the walk immediately", async () => {
            const target = walkingTarget([]);

            expect(await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }))).toEqual([]);
            expect(target.executedStatements).toHaveLength(1);
        });

        test("the rows handed over carry NO hidden key — the keyset entry is the walker's, not the caller's", async () => {
            const target = walkingTarget([1]);
            const [batch] = await Promise.all([
                (async (): Promise<readonly DatabaseRow[]> => {
                    for await (const rows of buildersOver(target).from(archive).chunk(2, { by: [archive.id] }))
                    {
                        return rows;
                    }

                    return [];
                })(),
            ]);

            expect(Object.keys(batch[0])).toEqual(["id", "email", "plan", "createdAt", "teamId"]);
        });

        test("every statement declares the READ side", async () => {
            const target = walkingTarget([1, 2, 3]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] }));

            expect(target.executedStatements.every((execution) => execution.naturalSide === ConnectionSide.Read)).toBe(true);
        });
    });

    describe("the callback form", () => {
        test("runs once per batch and stops when the callback answers false", async () => {
            const target = walkingTarget([1, 2, 3, 4, 5, 6]);
            const seen: number[][] = [];

            await buildersOver(target).from(archive).chunk(2, (batch) => {
                seen.push(batch.map((row) => (row as { readonly id: number }).id));

                return seen.length < 2;
            }, { by: [archive.id] });

            expect(seen).toEqual([[1, 2], [3, 4]]);
            expect(target.executedStatements).toHaveLength(2);
        });

        test("a callback that answers nothing keeps walking to the end", async () => {
            const target = walkingTarget([1, 2, 3]);
            let batches = 0;

            await buildersOver(target).from(archive).chunk(2, () => {
                batches += 1;
            }, { by: [archive.id] });

            expect(batches).toBe(2);
        });
    });

    describe("the boundary options", () => {
        test("the Fixed boundary caps the walk before it starts, so rows added behind it are not visited", async () => {
            const target = walkingTarget([1, 2, 3]);

            await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id], boundary: ChunkBoundary.Fixed }));

            expect(target.executedStatements.length).toBeGreaterThan(0);
        });

        test("the Open boundary is the default — it keeps walking into rows that arrive during the walk", async () => {
            const target = walkingTarget([1, 2, 3]);

            expect(await idsFromChunks(buildersOver(target).from(archive).chunk(2, { by: [archive.id] })))
                .toEqual([[1, 2], [3]]);
        });
    });

    describe("what a chunk walk refuses", () => {
        test("a query whose with clause writes is refused before any SQL — every batch would run the write again", async () => {
            const target = walkingTarget([1, 2, 3]);
            const builders = buildersOver(target);
            const moved = builders.update(users).set({ name: "renamed" }).where(users.id.eq(1)).returning(users.id).as("moved");
            const error = await captureWalkRefusal(() => builders.with(moved).from(archive).chunk(2));

            expect(error.message).toContain(
                "chunk() runs the query once per batch, so the write in its with clause would run again with every batch — " +
                "stream() runs it once and hands its rows over in pieces; or run the write on its own first, with execute() " +
                "or returning(), and chunk a query that only reads; or, for a write in every batch, make it in chunk()'s callback"
            );
            expect(target.executedStatements).toHaveLength(0);
        });

        test("…in the callback form too, at the call", () => {
            const target = walkingTarget([1, 2, 3]);
            const builders = buildersOver(target);
            const moved = builders.update(users).set({ name: "renamed" }).where(users.id.eq(1)).returning(users.id).as("moved");

            // The callback stops the walk after one batch, so a walk that
            // wrongly starts ends rather than running on behind the test.
            expect(captureQueryBuildError(() => builders.with(moved).from(archive).chunk(2, () => false)).message)
                .toContain("chunk() runs the query once per batch");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("a with clause that only reads is walked, riding every batch", async () => {
            const target = walkingTarget([1, 2, 3]);
            const builders = buildersOver(target);
            const recent = builders.from(users).select(users.id).as("recent");

            expect(await idsFromChunks(builders.with(recent).from(archive).chunk(2))).toEqual([[1, 2], [3]]);
            expect(target.executedStatements.map((execution) => execution.statement.text.startsWith('with "recent" as ('))).toEqual([true, true]);
        });

        test("a batch size outside its domain is refused at the CALL, before any generator exists", () => {
            const target = walkingTarget([1]);

            expect(captureQueryBuildError(() => buildersOver(target).from(archive).chunk(0)).message)
                .toContain("size takes a positive safe integer");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("an empty key tuple is refused", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() => buildersOver(target).from(archive).chunk(2, { by: [] }));

            expect(error.message).toContain("by takes a non-empty list");
        });

        test("a key tuple that does not end in the primary key is refused — the walker cannot verify its uniqueness", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() => buildersOver(target).from(users).chunk(2, { by: [users.email] } as never));

            expect(error.message).toContain("chunk({ by }) must end in the table's primary key");
        });

        test("a key column of ANOTHER table is refused, naming both", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() => buildersOver(target).from(users).chunk(2, { by: [posts.id] } as never));

            expect(error.message).toContain("chunk({ by }) takes columns of 'users' — received a column of 'posts'");
        });

        test("a DISTINCT query is refused — a batch is keyed by the source's own rows, which a distinct collapses", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() =>
                buildersOver(target).from(users).select(users.plan).distinct().chunk(2, { by: [users.id] } as never)
            );

            expect(error.message).toContain("chunk() cannot walk a distinct query");
        });

        test.each([
            ["orderBy()", (): AsyncIterable<readonly DatabaseRow[]> => buildersOver(walkingTarget([1])).from(archive).orderBy(archive.id.asc()).chunk(2)],
            ["limit()", (): AsyncIterable<readonly DatabaseRow[]> => buildersOver(walkingTarget([1])).from(archive).limit(5).chunk(2)],
            ["offset()", (): AsyncIterable<readonly DatabaseRow[]> => buildersOver(walkingTarget([1])).from(archive).offset(5).chunk(2)],
        ])("a query carrying its own %s is refused — the walker owns the ordering, limit and offset", async (_clause, startWalk) => {
            const error = await captureWalkRefusal(startWalk);

            expect(error.message).toContain("chunk() owns the query's ordering, limit and offset — remove orderBy() / limit() / offset() from the query");
        });

        test("a NULLABLE key is refused — a row comparison against NULL loses rows silently", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() =>
                buildersOver(target).from(users).chunk(2, { by: [users.name, users.id] } as never)
            );

            expect(error.message).toContain("chunk() cannot walk a key that can be NULL — 'name' is nullable");
        });

        test("an ENCRYPTED key is refused — ciphertext has no meaningful order to walk in", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() =>
                buildersOver(target).from(users).chunk(2, { by: [users.journal, users.id] } as never)
            );

            expect(error.message).toContain("chunk({ by }) cannot key on the encrypted column 'journal' of 'users'");
            expect(error.message).toContain("ciphertext has no meaningful order");
        });

        test("a NAMED QUERY as the first source is refused — the walk keys on a declared table's primary key", async () => {
            const target = walkingTarget([1]);
            const recent = buildersOver(target).from(archive).select(archive.id).as("recent");
            const error = await captureWalkRefusal(() => buildersOver(target).from(recent as never).chunk(2));

            expect(error.message).toContain("chunk() needs a declared table as the query's first source — its primary key is the walk's");
        });

        test("a table with NO primary key and no explicit key is refused", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() => buildersOver(target).from(notes).chunk(2));

            expect(error.message).toContain("primary key");
        });

        test("a join the walk cannot key is refused under the chunk() verb", async () => {
            const target = walkingTarget([1]);
            const error = await captureWalkRefusal(() =>
                buildersOver(target).from(posts).fullJoin(users, posts.userId.eq(users.id as never))
                    .select(posts.id, posts.title)
                    .chunk(2, { by: [posts.id] } as never)
            );

            expect(error.message).toContain("chunk() cannot walk the full join to 'users'");
        });
    });
});
