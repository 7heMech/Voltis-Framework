import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { UnrestrictedWriteError } from "#voltis/modules/Database/Errors/UnrestrictedWriteError";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RecordingQueryTarget, driverResult } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, authors, books } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";

/**
 * The soft-delete read filter on writes. A write's target is never
 * filtered: an UPDATE or a DELETE matches its WHERE exactly, so a purge
 * reaches a retired row. What a write reads — an UPDATE's FROM, a
 * DELETE's USING — is filtered in WHERE, and `withTrashed()` /
 * `onlyTrashed()` act on those sources as they do on a select's. The
 * returning form runs the same filtered statement, and the
 * unrestricted-write guard judges the caller's own WHERE, never the
 * filter.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const AUTHORS_LIVE = "\"authors\".\"deleted_at\" is null";

/** A recording target answering every statement with no rows, and the builders over it. */
function recordingHarness(): { readonly target: RecordingQueryTarget; readonly recordingBuilders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([], [], 0));

    return { target, recordingBuilders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
}

describe("writes and the soft-delete read filter", () => {
    describe("the sources a write reads", () => {
        test("an UPDATE's FROM source is filtered in WHERE", () => {
            const update = builders.update(archive).set({ email: "x" }).from(authors).where(archive.teamId.eq(authors.id));

            expect(update.toSql().text).toBe(
                `update "archive" set "email" = $1 from "authors" where "archive"."team_id" = "authors"."id" and ${AUTHORS_LIVE}`
            );
        });

        test("a DELETE's USING source is filtered in WHERE", () => {
            const deletion = builders.delete(books).using(authors).where(books.authorId.eq(authors.id));

            expect(deletion.toSql().text).toBe(
                `delete from "books" using "authors" where "books"."author_id" = "authors"."id" and ${AUTHORS_LIVE}`
            );
        });

        test("withTrashed() and onlyTrashed() act on those sources as on a select's", () => {
            const update = builders.update(archive).set({ email: "x" }).from(authors).where(archive.teamId.eq(authors.id));
            const deletion = builders.delete(books).using(authors).where(books.authorId.eq(authors.id));

            expect(update.withTrashed(authors).toSql().text).toBe(
                "update \"archive\" set \"email\" = $1 from \"authors\" where \"archive\".\"team_id\" = \"authors\".\"id\""
            );
            expect(deletion.onlyTrashed().toSql().text).toBe(
                "delete from \"books\" using \"authors\" where \"books\".\"author_id\" = \"authors\".\"id\" and \"authors\".\"deleted_at\" is not null"
            );
        });
    });

    describe("a write's target", () => {
        test("is never filtered: an UPDATE matches its WHERE exactly", () => {
            expect(builders.update(books).set({ title: "x" }).where(books.id.eq(1)).toSql().text).toBe(
                "update \"books\" set \"title\" = $1 where \"books\".\"id\" = $2"
            );
        });

        test("so a purge DELETE reaches a retired row", () => {
            expect(builders.delete(books).where(books.deletedAt.isNotNull()).toSql().text).toBe(
                "delete from \"books\" where \"books\".\"deleted_at\" is not null"
            );
        });

        test.each([
            ["an UPDATE", () => builders.update(books).set({ title: "x" }).where(books.id.eq(1)).withTrashed(books)],
            ["a DELETE", () => builders.delete(books).where(books.id.eq(1)).withTrashed(books)],
        ])("naming %s's own target is refused when the statement is built, since a target is not a source it reads", (_write, nameTarget) => {
            const named = nameTarget();
            const refusal = FailureCapture.thrown(() => named.toSql(), QueryBuildError);

            expect(refusal.message).toContain("withTrashed() names 'books', which this statement does not read as a soft-delete source");
        });

        test.each([
            ["an UPDATE", () => builders.update(books).set({ title: "x" }).where(books.id.eq(1)).withTrashed(archive)],
            ["a DELETE", () => builders.delete(books).where(books.id.eq(1)).onlyTrashed(archive)],
        ])("naming a table without the option is refused at the call on %s too", (_write, nameWithoutOption) => {
            const refusal = FailureCapture.thrown(nameWithoutOption, QueryBuildError);

            expect(refusal.message).toContain("names 'archive', whose table() declares no softDeletes option");
        });

        test("withTrashed() naming no table changes nothing on a write that reads no soft-delete source", () => {
            const update = builders.update(books).set({ title: "x" }).where(books.id.eq(1));

            expect(update.withTrashed().toSql()).toEqual(update.toSql());
        });

        // Regression: it did nothing there, so a write asked to touch only
        // retired rows touched every row its WHERE matched. Whether it should
        // narrow the written table instead is VOLT-606's to decide.
        test.each([
            [
                "an UPDATE reading no table",
                () => builders.update(books).set({ title: "x" }).where(books.id.gt(0)).onlyTrashed(),
                "an update reads in from(), and this one reads none that declares the softDeletes option; the table it updates is " +
                "never filtered, so match that table's retired rows in where()",
            ],
            [
                "an UPDATE reading only a table without the option",
                () => builders.update(books).set({ title: "x" }).from(archive).where(books.authorId.eq(archive.teamId)).onlyTrashed(),
                "an update reads in from(), and this one reads none that declares the softDeletes option",
            ],
            [
                "a DELETE reading no table",
                () => builders.delete(books).where(books.id.gt(0)).onlyTrashed(),
                "a delete reads in using(), and this one reads none that declares the softDeletes option; the table it deletes " +
                "from is never filtered, so match that table's retired rows in where()",
            ],
        ])("onlyTrashed() naming no table on %s is refused when the statement is built, never at the call, since its target is never filtered", (_write, askForRetiredRows, refusalPhrase) => {
            const write = askForRetiredRows();
            const refusal = FailureCapture.thrown(() => write.toSql(), QueryBuildError);

            expect(refusal.message).toContain(refusalPhrase);
        });

        test("such a write sends nothing, through its terminal or its returning form", async () => {
            const { target, recordingBuilders } = recordingHarness();
            const deletion = recordingBuilders.delete(books).where(books.id.gt(0)).onlyTrashed();

            await FailureCapture.rejection(async () => await deletion.execute(), QueryBuildError);
            FailureCapture.thrown(() => deletion.returning(books.id), QueryBuildError);

            expect(target.executedStatements).toEqual([]);
        });
    });

    describe("the returning form", () => {
        test.each([
            [
                "an UPDATE",
                () => builders.update(books).set({ title: "x" }).from(authors).where(books.authorId.eq(authors.id)).returning(books.id),
                "update \"books\" set \"title\" = $1 from \"authors\" where \"books\".\"author_id\" = \"authors\".\"id\" " +
                `and ${AUTHORS_LIVE} returning "books"."id" as "c0"`,
            ],
            [
                "a DELETE",
                () => builders.delete(books).using(authors).where(books.authorId.eq(authors.id)).returning(books.id),
                `delete from "books" using "authors" where "books"."author_id" = "authors"."id" and ${AUTHORS_LIVE} returning "books"."id" as "c0"`,
            ],
        ])("returning() on %s runs the filtered statement", (_write, build, expectedText) => {
            expect(build().toSql().text).toBe(expectedText);
        });

        test("get() on the returning form sends that filtered statement", async () => {
            const { target, recordingBuilders } = recordingHarness();

            await recordingBuilders.delete(books).using(authors).where(books.authorId.eq(authors.id)).returning(books.id).get();

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([
                `delete from "books" using "authors" where "books"."author_id" = "authors"."id" and ${AUTHORS_LIVE} returning "books"."id" as "c0"`,
            ]);
        });

        test("returning() takes the statement as it is built, so a call naming a source the write does not read is refused right there", () => {
            const refusal = FailureCapture.thrown(
                () => builders.update(books).set({ title: "x" }).where(books.id.eq(1)).withTrashed(authors).returning(),
                QueryBuildError
            );

            expect(refusal.message).toContain("withTrashed() names 'authors', which this statement does not read as a soft-delete source");
        });

        test("a returning write named as a query carries the filter into the CTE it becomes", () => {
            const moved = builders.update(books).set({ title: "x" }).from(authors).where(books.authorId.eq(authors.id)).returning(books.id).as("moved");

            expect(builders.with(moved).from(moved).toSql().text).toStartWith(
                "with \"moved\" as (update \"books\" set \"title\" = $1 from \"authors\" " +
                `where "books"."author_id" = "authors"."id" and ${AUTHORS_LIVE} returning "books"."id" as "id") select`
            );
        });
    });

    describe("the unrestricted-write guard judges the caller's own WHERE, never the filter", () => {
        test.each([
            ["an UPDATE", "update", "archive", (writeBuilders: QueryBuilderFactory) => writeBuilders.update(archive).set({ email: "x" }).from(authors).execute()],
            ["a DELETE", "delete", "books", (writeBuilders: QueryBuilderFactory) => writeBuilders.delete(books).using(authors).execute()],
            ["a DELETE's returning form", "delete", "books", (writeBuilders: QueryBuilderFactory) => writeBuilders.delete(books).using(authors).returning().get()],
        ])("%s with no WHERE of its own is refused, though its filtered statement has one, and nothing is sent", async (_write, verb, tableName, run) => {
            const { target, recordingBuilders } = recordingHarness();

            const refusal = await FailureCapture.rejection(() => run(recordingBuilders), UnrestrictedWriteError);

            expect(refusal.message).toContain(`Refusing to ${verb} every row of '${tableName}': the statement has no where clause`);
            expect(target.executedStatements).toEqual([]);
        });

        test.each([
            [
                "an UPDATE",
                (writeBuilders: QueryBuilderFactory) => writeBuilders.update(archive).set({ email: "x" }).from(authors).allowUnrestricted().execute(),
                `update "archive" set "email" = $1 from "authors" where ${AUTHORS_LIVE}`,
            ],
            [
                "a DELETE",
                (writeBuilders: QueryBuilderFactory) => writeBuilders.delete(books).using(authors).allowUnrestricted().execute(),
                `delete from "books" using "authors" where ${AUTHORS_LIVE}`,
            ],
        ])("allowUnrestricted() on %s sends the statement, its only WHERE the filter", async (_write, run, expectedText) => {
            const { target, recordingBuilders } = recordingHarness();

            await run(recordingBuilders);

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([expectedText]);
        });
    });

    describe("raw SQL is never filtered", () => {
        test("a table spliced into a template is read as written", () => {
            const update = builders.update(archive)
                .set({ email: "x" })
                .where(sql`exists (select 1 from ${books} where ${books.authorId} = ${archive.teamId})`);

            expect(update.toSql().text).toBe(
                "update \"archive\" set \"email\" = $1 where exists (select 1 from \"books\" where \"books\".\"author_id\" = \"archive\".\"team_id\")"
            );
        });
    });
});
