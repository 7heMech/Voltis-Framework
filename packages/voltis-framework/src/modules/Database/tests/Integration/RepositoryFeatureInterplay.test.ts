import { afterEach, describe, expect, test } from "bun:test";

import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * How a table's options work together in a repository's commits. On a
 * table with soft deletes, timestamps and a version column, a removal
 * retires the row at the commit's one time and moves its version on
 * unchecked, writing none of the object's own edits, which a later
 * restore writes, requiring the version the retirement moved to. A
 * builder write to a row the request loaded moves its version without
 * the unit of work seeing it, so a later save of that row still
 * requires the version it was loaded with, and is stale.
 */

const entries = table("entries", {
    id: idPrimaryKey(),
    title: text(),
    version: integer().default(1),
    ...timestamps(),
    ...softDeletes(),
}, { softDeletes: true, timestamps: true, versionColumn: true });

class EntryRepository extends TableRepository<typeof entries>
{
    protected readonly table = entries;
}

/** The time every commit in these cases stamps, read from the frozen clock. */
const COMMIT_TIME = Instant.fromIso("2026-10-15T12:00:00Z");

/** The times the stored entry was created and last updated. */
const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];

/** Entry 1, live, at version 3. */
function bindStoredEntry(): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind()
        .hold("entries", [{ id: 1, title: "first", version: 3, created_at: STORED_TIME, updated_at: STORED_TIME, deleted_at: null }]);

    boundDatabases.push(database);

    return database;
}

/** Each UPDATE's text and parameters, in the order they were sent. */
function updatesSent(database: FakeOrmDatabase): readonly (readonly [string, readonly unknown[]])[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("update "))
        .map((statement) => [statement.text, statement.parameters] as const);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    resetBoundClock();
});

describe("a table with soft deletes, timestamps and a version column", () => {
    test("a removal retires the row in one UPDATE: its soft-delete column and update time at the commit's one time, its version moved on unchecked", async () => {
        const database = bindStoredEntry();
        const repository = new EntryRepository();

        await runInTestRequestScope(async () =>
        {
            const entry = await repository.findOrFail(1);

            repository.remove(entry);
            await database.engine.commit();

            expect([entry.deletedAt, entry.updatedAt, entry.createdAt, entry.version]).toEqual([COMMIT_TIME, COMMIT_TIME, STORED_TIME, 4]);
        });

        expect(updatesSent(database)).toEqual([[
            'update "entries" set "deleted_at" = $1, "updated_at" = $2, "version" = "entries"."version" + $3 where "entries"."id" = $4 and "entries"."deleted_at" is null',
            [COMMIT_TIME, COMMIT_TIME, 1, 1],
        ]]);
    });

    test("removed in one commit and restored in the next, in one request: the retirement writes none of the object's edits, and the restore writes them, requiring the version the retirement moved to", async () => {
        const database = bindStoredEntry();
        const repository = new EntryRepository();

        await runInTestRequestScope(async () =>
        {
            const entry = await repository.findOrFail(1);

            entry.title = "edited before the removal";
            repository.remove(entry);
            await database.engine.commit();

            repository.restore(entry);
            await database.engine.commit();

            expect([entry.title, entry.deletedAt, entry.version]).toEqual(["edited before the removal", null, 5]);
        });

        expect(updatesSent(database)).toEqual([
            [
                'update "entries" set "deleted_at" = $1, "updated_at" = $2, "version" = "entries"."version" + $3 where "entries"."id" = $4 and "entries"."deleted_at" is null',
                [COMMIT_TIME, COMMIT_TIME, 1, 1],
            ],
            [
                'update "entries" set "title" = $1, "deleted_at" = $2, "updated_at" = $3, "version" = "entries"."version" + $4 where "entries"."id" = $5 and "entries"."version" = $6',
                ["edited before the removal", null, COMMIT_TIME, 1, 1, 4],
            ],
        ]);
    });

    test("a builder write to a row the request loaded moves its version unseen, so a later save of the row requires the version it loaded, and is stale", async () => {
        const database = bindStoredEntry();
        const repository = new EntryRepository();

        await runInTestRequestScope(async () =>
        {
            const entry = await repository.findOrFail(1);

            await db().update(entries).set({ title: "written by the builder" }).where(entries.id.eq(1)).execute();

            expect(entry.version).toBe(3);

            entry.title = "saved by the repository";
            repository.stage(entry);
            // The fake keeps no versions, so the server's answer to an
            // UPDATE requiring version 3 of a row now at 4 — no row — is
            // scripted.
            database.answerNoRowsToNextStatementContaining('update "entries"');

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), StaleEntityError);

            expect([refusal.reason, refusal.versionChecked]).toEqual(["update-affected-no-row", true]);
        });

        const [builderUpdate, repositoryUpdate] = updatesSent(database);

        expect(builderUpdate?.[0]).toContain('"version" = "entries"."version" + $');
        expect(builderUpdate?.[0]).not.toContain('"entries"."version" = $');
        expect(repositoryUpdate).toEqual([
            'update "entries" set "title" = $1, "updated_at" = $2, "version" = "entries"."version" + $3 where "entries"."id" = $4 and "entries"."version" = $5',
            ["saved by the repository", COMMIT_TIME, 1, 1, 3],
        ]);
    });
});
