import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies, buildQueryBuilderServices } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";

/**
 * What a query-builder write adds for the columns its table declares
 * writes manage: the `timestamps` option's times, stamped from the
 * framework clock read when the statement compiles, and the
 * `versionColumn` option's version, moved on by one. The statement a
 * caller wrote is otherwise left as it is — a column it sets itself
 * keeps its value, and a table without the options is written exactly
 * as asked — so the unit of work, which sets both itself, is unchanged.
 * Each case pins the whole statement, since where an addition lands
 * (an UPDATE's SET, an upsert's or a merge's arm, an INSERT's rows) is
 * the point.
 */

const posts = table("posts", {
    id: idPrimaryKey(),
    slug: text().unique(),
    title: text(),
    views: integer().default(0),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });
const events = table("events", {
    id: idPrimaryKey(),
    title: text(),
    publishedAt: timestamptz(3).default(now()),
    editedAt: timestamptz(3).default(now()),
}, { timestamps: { createdAt: "publishedAt", updatedAt: "editedAt" } });
const notes = table("notes", { id: idPrimaryKey(), body: text(), version: integer().default(1), ...timestamps() });
const drafts = table("drafts", { id: idPrimaryKey(), title: text() });

const FIRST_TIME = Instant.fromIso("2026-10-19T09:00:01Z");
const SECOND_TIME = Instant.fromIso("2026-10-19T09:00:02Z");
const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

/**
 * A statement clock that hands out a later time on every reading, so a
 * case can tell which compilation a stamp came from: the first reading
 * is `FIRST_TIME`, the second `SECOND_TIME`.
 */
class StatementClockProbe
{
    private readingCount: number = 0;

    public readonly read = (): Instant =>
    {
        this.readingCount += 1;

        return Instant.fromIso("2026-10-19T09:00:00Z").plus({ seconds: this.readingCount });
    };
}

function harness(): { readonly builders: QueryBuilderFactory; readonly target: RecordingQueryTarget }
{
    const target = new RecordingQueryTarget();
    const clock = new StatementClockProbe();

    target.scriptDefaultResult(driverResult([], [], 1));

    return { builders: new QueryBuilderFactory(buildQueryBuilderDependencies(target, { statementClock: clock.read })), target };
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

function sqlOf(statement: { toSql(): CompiledStatement }): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const compiled = statement.toSql();

    return { text: compiled.text, parameters: compiled.parameters };
}

describe("an update", () => {
    test("one that sets a value stamps the update time and moves the version on, after its own assignments", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4',
            parameters: ["renamed", FIRST_TIME, 1, 7],
        });
    });

    test("one made only of increments moves the version on and leaves the update time alone", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).increment(posts.views).where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "views" = "posts"."views" + $1, "version" = "posts"."version" + $2 where "posts"."id" = $3',
            parameters: [1, 1, 7],
        });
    });

    test("…and so does one made only of decrements", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).decrement(posts.views, 2).where(posts.id.eq(7))).text).not.toContain('"updated_at"');
    });

    test("withTimestamps() stamps the update time of one made only of increments", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).increment(posts.views).withTimestamps().where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "views" = "posts"."views" + $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4',
            parameters: [1, FIRST_TIME, 1, 7],
        });
    });

    test("an increment beside a set() is stamped, since the update sets a value, whichever is called first", () => {
        const { builders } = harness();
        const incrementFirst = builders.update(posts).increment(posts.views).set({ title: "renamed" }).where(posts.id.eq(7));
        const setFirst = builders.update(posts).set({ title: "renamed" }).increment(posts.views).where(posts.id.eq(7));

        expect(sqlOf(incrementFirst).text)
            .toBe('update "posts" set "views" = "posts"."views" + $1, "title" = $2, "updated_at" = $3, "version" = "posts"."version" + $4 where "posts"."id" = $5');
        expect(sqlOf(setFirst).text)
            .toBe('update "posts" set "title" = $1, "views" = "posts"."views" + $2, "updated_at" = $3, "version" = "posts"."version" + $4 where "posts"."id" = $5');
    });

    test("withoutTimestamps() leaves the update time alone and still moves the version on", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "renamed" }).withoutTimestamps().where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "title" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3',
            parameters: ["renamed", 1, 7],
        });
    });

    test("withoutVersioning() leaves the version alone and still stamps the update time", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "renamed" }).withoutVersioning().where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "title" = $1, "updated_at" = $2 where "posts"."id" = $3',
            parameters: ["renamed", FIRST_TIME, 7],
        });
    });

    test("both opt-outs give the update exactly as it was written", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "renamed" }).withoutTimestamps().withoutVersioning().where(posts.id.eq(7))))
            .toEqual({ text: 'update "posts" set "title" = $1 where "posts"."id" = $2', parameters: ["renamed", 7] });
    });

    test("the opt-outs apply to the whole statement, called before set() or after it", () => {
        const { builders } = harness();
        const optedOutFirst = builders.update(posts).withoutTimestamps().withoutVersioning().set({ title: "renamed" }).where(posts.id.eq(7));
        const optedOutLast = builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(7)).withoutTimestamps().withoutVersioning();

        expect([sqlOf(optedOutFirst).text, sqlOf(optedOutLast).text]).toEqual([
            'update "posts" set "title" = $1 where "posts"."id" = $2',
            'update "posts" set "title" = $1 where "posts"."id" = $2',
        ]);
    });

    test("the last of withTimestamps() and withoutTimestamps() wins", () => {
        const { builders } = harness();
        const incremented = builders.update(posts).increment(posts.views).where(posts.id.eq(7));

        expect(sqlOf(incremented.withoutTimestamps().withTimestamps()).text).toContain('"updated_at" = $2');
        expect(sqlOf(incremented.withTimestamps().withoutTimestamps()).text).not.toContain('"updated_at"');
    });

    test("an update time or a version the update sets itself keeps its value and is never added again", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "imported", updatedAt: STORED_TIME, version: 40 }).where(posts.id.eq(7)))).toEqual({
            text: 'update "posts" set "title" = $1, "updated_at" = $2, "version" = $3 where "posts"."id" = $4',
            parameters: ["imported", STORED_TIME, 40, 7],
        });
    });

    test("an aliased target moves the version through its alias", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(alias(posts, "p")).set({ title: "renamed" }).allowUnrestricted()).text)
            .toBe('update "posts" as "p" set "title" = $1, "updated_at" = $2, "version" = "p"."version" + $3');
    });

    test("a table naming its own timestamp columns has the one it names for updates stamped", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(events).set({ title: "moved" }).where(events.id.eq(1))).text)
            .toBe('update "events" set "title" = $1, "edited_at" = $2 where "events"."id" = $3');
    });

    test("a table without the options is written as asked, its timestamps() columns and version column untouched", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(notes).set({ body: "edited" }).where(notes.id.eq(1)))).toEqual({
            text: 'update "notes" set "body" = $1 where "notes"."id" = $2',
            parameters: ["edited", 1],
        });
        expect(sqlOf(builders.update(notes).set({ body: "edited" }).withoutTimestamps().withoutVersioning().where(notes.id.eq(1))).text)
            .toBe('update "notes" set "body" = $1 where "notes"."id" = $2');
    });

    test("withTimestamps() on a table without the timestamps option is a compile error, and refused should one reach it", () => {
        const { builders } = harness();

        const error = captureQueryBuildError(() =>
            // @ts-expect-error — withTimestamps() is a compile error on a table declared without the option
            builders.update(notes).increment(notes.version).withTimestamps()
        );

        expect(error.message).toContain("withTimestamps() stamps the update time of a table with the timestamps option, and 'notes' declares none");
    });
});

describe("an insert", () => {
    test("every row of values is stamped with both times, added as columns", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(posts).values([{ slug: "a", title: "A" }, { slug: "b", title: "B" }]))).toEqual({
            text: 'insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4), ($5, $6, $7, $8)',
            parameters: ["a", "A", FIRST_TIME, FIRST_TIME, "b", "B", FIRST_TIME, FIRST_TIME],
        });
    });

    test("a time a row sets itself is kept, and a row that leaves the column to its default is stamped", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(posts).values([{ slug: "a", title: "A" }, { slug: "b", title: "B", createdAt: STORED_TIME }]))).toEqual({
            text: 'insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4), ($5, $6, $7, $8)',
            parameters: ["a", "A", FIRST_TIME, FIRST_TIME, "b", "B", STORED_TIME, FIRST_TIME],
        });
    });

    test("never writes the version: the column's default is the version a new row starts at", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(posts).values({ slug: "a", title: "A" })).text).not.toContain('"version"');
    });

    test("an insert from a select is not stamped: its rows take the columns' defaults", () => {
        const { builders } = harness();
        const insert = builders.insert(posts).columns(posts.slug, posts.title).from(builders.from(drafts).select(drafts.title.as("slug"), drafts.title));

        expect(sqlOf(insert)).toEqual({
            text: 'insert into "posts" ("slug", "title") select "drafts"."title" as "slug", "drafts"."title" as "title" from "drafts"',
            parameters: [],
        });
    });

    test("withoutTimestamps() leaves the rows as written, to the columns' defaults, called before values() or after it", () => {
        const { builders } = harness();
        const optedOutFirst = builders.insert(posts).withoutTimestamps().values({ slug: "a", title: "A" });
        const optedOutLast = builders.insert(posts).values({ slug: "a", title: "A" }).withoutTimestamps();

        for (const insert of [optedOutFirst, optedOutLast])
        {
            expect(sqlOf(insert)).toEqual({ text: 'insert into "posts" ("slug", "title") values ($1, $2)', parameters: ["a", "A"] });
        }
    });

    test("a table without the timestamps option is written as asked", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(notes).values({ body: "a" }))).toEqual({ text: 'insert into "notes" ("body") values ($1)', parameters: ["a"] });
    });
});

describe("an upsert", () => {
    test("doUpdate() stamps its arm's update time and moves the version on, beside the stamped row", () => {
        const { builders } = harness();
        const upsert = builders.insert(posts).values({ slug: "a", title: "A" }).onConflict(posts.slug).doUpdate({ set: { title: excluded(posts.title) } });

        expect(sqlOf(upsert)).toEqual({
            text: 'insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4) on conflict ("slug") ' +
                'do update set "title" = excluded."title", "updated_at" = $5, "version" = "posts"."version" + $6',
            parameters: ["a", "A", FIRST_TIME, FIRST_TIME, FIRST_TIME, 1],
        });
    });

    test("doUpdateFromExcluded() copies what the insert wrote, never the creation time the framework stamped", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(posts).values({ slug: "a", title: "A" }).onConflict(posts.slug).doUpdateFromExcluded()).text).toBe(
            'insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4) on conflict ("slug") ' +
            'do update set "title" = excluded."title", "updated_at" = $5, "version" = "posts"."version" + $6'
        );
    });

    test("doNothing() has no arm to stamp, and its row is stamped as any insert's", () => {
        const { builders } = harness();

        expect(sqlOf(builders.insert(posts).values({ slug: "a", title: "A" }).onConflict(posts.slug).doNothing()).text)
            .toBe('insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4) on conflict ("slug") do nothing');
    });

    test("withoutVersioning() leaves the arm's version alone, and withoutTimestamps() stamps neither the row nor the arm", () => {
        const { builders } = harness();
        const upsert = builders.insert(posts).values({ slug: "a", title: "A" }).onConflict(posts.slug).doUpdate({ set: { title: excluded(posts.title) } });

        expect(sqlOf(upsert.withoutVersioning()).text).toBe(
            'insert into "posts" ("slug", "title", "created_at", "updated_at") values ($1, $2, $3, $4) on conflict ("slug") ' +
            'do update set "title" = excluded."title", "updated_at" = $5'
        );
        expect(sqlOf(upsert.withoutTimestamps()).text).toBe(
            'insert into "posts" ("slug", "title") values ($1, $2) on conflict ("slug") ' +
            'do update set "title" = excluded."title", "version" = "posts"."version" + $3'
        );
    });

    test("the opt-outs called before onConflict() still reach its arm", () => {
        const { builders } = harness();
        const upsert = builders.insert(posts).values({ slug: "a", title: "A" }).withoutTimestamps().withoutVersioning()
            .onConflict(posts.slug).doUpdate({ set: { title: excluded(posts.title) } });

        expect(sqlOf(upsert).text).toBe('insert into "posts" ("slug", "title") values ($1, $2) on conflict ("slug") do update set "title" = excluded."title"');
    });

    test("an insert from a select stamps its arm and leaves its rows to the columns' defaults", () => {
        const { builders } = harness();
        const upsert = builders.insert(posts).columns(posts.slug, posts.title)
            .from(builders.from(drafts).select(drafts.title.as("slug"), drafts.title))
            .onConflict(posts.slug).doUpdate({ set: { title: excluded(posts.title) } });

        expect(sqlOf(upsert)).toEqual({
            text: 'insert into "posts" ("slug", "title") select "drafts"."title" as "slug", "drafts"."title" as "title" from "drafts" on conflict ("slug") ' +
                'do update set "title" = excluded."title", "updated_at" = $1, "version" = "posts"."version" + $2',
            parameters: [FIRST_TIME, 1],
        });
    });

    test("an arm that sets the update time or the version itself keeps its values", () => {
        const { builders } = harness();
        const upsert = builders.insert(posts).values({ slug: "a", title: "A" }).onConflict(posts.slug)
            .doUpdate({ set: { title: excluded(posts.title), updatedAt: excluded(posts.updatedAt), version: 1 } });

        expect(sqlOf(upsert).text).toContain('do update set "title" = excluded."title", "updated_at" = excluded."updated_at", "version" = $5');
    });
});

describe("a merge", () => {
    test("an update arm is stamped and versioned, an insert arm gets both times, and a delete arm is left alone", () => {
        const { builders } = harness();
        const merge = builders.merge(posts).using(drafts, posts.id.eq(drafts.id as never))
            .whenMatched().thenUpdate({ title: "x" })
            .whenNotMatched().thenInsert({ slug: "s", title: "y" })
            .whenNotMatchedBySource().thenDelete();

        expect(sqlOf(merge)).toEqual({
            text: 'merge into "posts" using "drafts" on "posts"."id" = "drafts"."id" ' +
                'when matched then update set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 ' +
                'when not matched then insert ("slug", "title", "created_at", "updated_at") values ($4, $5, $6, $7) ' +
                "when not matched by source then delete",
            parameters: ["x", FIRST_TIME, 1, "s", "y", FIRST_TIME, FIRST_TIME],
        });
    });

    test("withoutTimestamps() and withoutVersioning() turn its additions off, whatever is called after them", () => {
        const { builders } = harness();
        const merge = builders.merge(posts).using(drafts, posts.id.eq(drafts.id as never))
            .withoutTimestamps()
            .withoutVersioning()
            .withTrashed()
            .whenMatched().thenUpdate({ title: "x" })
            .whenNotMatched().thenInsert({ slug: "s", title: "y" });

        expect(sqlOf(merge).text).toBe(
            'merge into "posts" using "drafts" on "posts"."id" = "drafts"."id" when matched then update set "title" = $1 ' +
            'when not matched then insert ("slug", "title") values ($2, $3)'
        );
    });
});

describe("the time a write stamps", () => {
    test("is read each time the statement compiles, so one builder run twice stamps two times", async () => {
        const { builders, target } = harness();
        const update = builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(7));

        await update.execute();
        await update.execute();

        expect(target.executedStatements.map((execution) => execution.statement.parameters[1])).toEqual([FIRST_TIME, SECOND_TIME]);
    });

    test("is one time for every stamp of one statement", () => {
        const { builders } = harness();
        const parameters = sqlOf(builders.insert(posts).values([{ slug: "a", title: "A" }, { slug: "b", title: "B" }])).parameters;

        expect(parameters.filter((parameter) => parameter instanceof Instant)).toEqual([FIRST_TIME, FIRST_TIME, FIRST_TIME, FIRST_TIME]);
    });

    test("is stamped on a write with returning()", () => {
        const { builders } = harness();

        expect(sqlOf(builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(1)).returning(posts.version))).toEqual({
            text: 'update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 returning "posts"."version" as "c0"',
            parameters: ["renamed", FIRST_TIME, 1, 1],
        });
    });

    test("is stamped on a write a select's with clause carries, when the select compiles", () => {
        const { builders } = harness();
        const moved = builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(1)).returning(posts.id).as("moved");
        const compiled = sqlOf(builders.with(moved).from(drafts).select(drafts.id));

        expect(compiled.text).toStartWith('with "moved" as (update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3');
        expect(compiled.parameters).toEqual(["renamed", FIRST_TIME, 1, 1]);
    });

    test("is required to compile a write that stamps: the grammar refuses one compiled without it", () => {
        const update = harness().builders.update(posts).set({ title: "renamed" }).where(posts.id.eq(1));
        const grammar = buildQueryBuilderServices().grammar;

        expect(captureQueryBuildError(() => grammar.compile(update.node)).message).toContain(
            "a write that stamps its table's timestamps was compiled without the time to stamp them with; compile it " +
            "through its builder, which reads the framework clock when it compiles"
        );
    });

    test("is not required to compile a write that stamps nothing", () => {
        const update = harness().builders.update(notes).set({ body: "edited" }).where(notes.id.eq(1));

        expect(buildQueryBuilderServices().grammar.compile(update.node).statement.text).toBe('update "notes" set "body" = $1 where "notes"."id" = $2');
    });
});
