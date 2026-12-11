import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "#voltis/modules/Database/Sql/TaggedSqlCompiler";
import { exists } from "#voltis/modules/Database/Query/Helpers/exists";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RecordingQueryTarget, driverResult } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";

/**
 * Where a WITH clause that writes may stand. Postgres runs an INSERT,
 * UPDATE, DELETE or MERGE in a WITH clause only at the top of a
 * statement, and refuses one anywhere else (SQLSTATE 0A000). The
 * wrappers the builder makes itself — the existence test of
 * `exists()` / `notExists()`, and a `count()` over the whole
 * statement — lift the clause onto their own top, so they run as
 * written; every other place one statement stands inside another
 * refuses it before any SQL, naming where it stood. A read-only WITH
 * clause stays where the statement put it. A select builder spliced
 * into a tagged template is written whole, its clause included, and
 * the builder cannot see where the template puts it: that position is
 * the server's to judge.
 *
 * The refusals are the MVP's answer; VOLT-605 is to support every
 * nested position by lifting the clause instead.
 */

const STAMPED_AT = Instant.fromIso("2026-10-21T09:30:00.000Z");

/** A table with the timestamps option, so an UPDATE of it stamps the time the statement compiles at. */
const notes = table("notes", { id: serial().primaryKey(), body: text(), ...timestamps() }, { timestamps: true });

/** An insert target for the archive's ids. */
const copies = table("copies", { id: serial().primaryKey(), archiveId: integer("archive_id") });

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const TOUCHED =
    "with \"touched\" as (update \"archive\" set \"email\" = $1 where \"archive\".\"id\" = $2 returning \"archive\".\"id\" as \"id\")";

/** The archive rows an UPDATE changes, named for a WITH clause: a member that writes. */
function touchedArchive(writeBuilders: QueryBuilderFactory = builders)
{
    return writeBuilders.update(archive).set({ email: "x" }).where(archive.id.eq(1)).returning(archive.id).as("touched");
}

/** The ids the UPDATE returned, read by a select whose WITH clause writes. */
function readOfTouched(writeBuilders: QueryBuilderFactory = builders)
{
    const touched = touchedArchive(writeBuilders);

    return writeBuilders.with(touched).from(touched).select(touched.id);
}

/** A recording target answering an existence test, a count and everything else, with builders stamping a fixed time. */
function recordingHarness(): { readonly target: RecordingQueryTarget; readonly recordingBuilders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptResultFor("exists (", driverResult([{ c0: true }], ["c0"]));
    target.scriptResultFor("count(", driverResult([{ c0: "1" }], ["c0"]));
    target.scriptDefaultResult(driverResult([], []));

    return {
        target: target,
        recordingBuilders: new QueryBuilderFactory(buildQueryBuilderDependencies(target, { statementClock: () => STAMPED_AT })),
    };
}

describe("a WITH clause that writes", () => {
    describe("the wrappers the builder makes lift it onto their own top", () => {
        test("exists() and notExists() test the select beneath the lifted clause", async () => {
            const { target, recordingBuilders } = recordingHarness();

            await readOfTouched(recordingBuilders).exists();
            await readOfTouched(recordingBuilders).notExists();

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([
                `${TOUCHED} select exists (select "touched"."id" as "id" from "touched") as "c0"`,
                `${TOUCHED} select not exists (select "touched"."id" as "id" from "touched") as "c0"`,
            ]);
        });

        test("exists() binds the time a write stamps, so a member that stamps its table runs", async () => {
            const { target, recordingBuilders } = recordingHarness();
            const edited = recordingBuilders.update(notes).set({ body: "x" }).where(notes.id.eq(1)).returning(notes.id).as("edited");

            await recordingBuilders.with(edited).from(edited).exists();

            const [execution] = target.executedStatements;

            expect(execution?.statement.text).toStartWith(
                "with \"edited\" as (update \"notes\" set \"body\" = $1, \"updated_at\" = $2 where \"notes\".\"id\" = $3"
            );
            expect(execution?.statement.parameters[1]).toBe(STAMPED_AT);
        });

        test("a count() over the whole statement — after distinct(), say — counts beneath the lifted clause", async () => {
            const { target, recordingBuilders } = recordingHarness();

            await readOfTouched(recordingBuilders).distinct().count();

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([
                `${TOUCHED} select count(*) as "c0" from (select distinct "touched"."id" as "id" from "touched") as "voltis_count"`,
            ]);
        });

        test("an inline count() needs no lifting: the statement's own top is the count's", async () => {
            const { target, recordingBuilders } = recordingHarness();

            await readOfTouched(recordingBuilders).count();

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([
                `${TOUCHED} select count(*) as "c0" from "touched"`,
            ]);
        });

        test("a read-only WITH clause stays where the statement put it", async () => {
            const { target, recordingBuilders } = recordingHarness();
            const listed = recordingBuilders.from(archive).select(archive.id).as("listed");

            await recordingBuilders.with(listed).from(listed).exists();

            expect(target.executedStatements.map((execution) => execution.statement.text)).toEqual([
                "select exists (with \"listed\" as (select \"archive\".\"id\" as \"id\" from \"archive\") " +
                "select \"listed\".\"id\" as \"id\" from \"listed\") as \"c0\"",
            ]);
        });
    });

    describe("every other place one statement stands inside another refuses it, before any SQL", () => {
        test.each([
            [
                "an insert's select",
                () => builders.insert(copies).columns(copies.archiveId).from(readOfTouched().select(touchedArchive().id.as("archiveId"))),
            ],
            [
                "the named query 'outer'",
                () => builders.from(readOfTouched().as("outer")),
            ],
            [
                "the with-clause member 'outer'",
                () =>
                {
                    const outer = readOfTouched().as("outer");

                    return builders.with(outer).from(outer);
                },
            ],
            [
                "a subquery",
                () => builders.from(archive).where(archive.id.eq(readOfTouched().single())),
            ],
            [
                "an exists() subquery",
                () => builders.from(archive).where(exists(readOfTouched())),
            ],
            [
                "an in() subquery",
                () => builders.from(archive).where(archive.id.in(readOfTouched().single())),
            ],
        ])("%s cannot carry one", (position, build) => {
            const refusal = FailureCapture.thrown(() => build().toSql(), QueryBuildError);

            expect(refusal.message).toContain(`${position} cannot carry a WITH clause that writes`);
            expect(refusal.message).toContain("declare it with with() on the statement that holds this one");
        });

        test.each([
            ["left", () => readOfTouched().union(builders.from(archive).select(archive.id))],
            ["right", () => builders.from(archive).select(archive.id).union(readOfTouched())],
        ])("a set operation's %s side cannot carry one, since nothing above a side can declare it instead", (_side, build) => {
            const refusal = FailureCapture.thrown(() => build().toSql(), QueryBuildError);

            expect(refusal.message).toContain("a set operation's side cannot carry a WITH clause that writes");
            expect(refusal.message).toContain("run the write as a statement of its own");
        });

        test("a member that writes cannot carry one of its own either", () => {
            const touched = touchedArchive();
            const chained = builders.with(touched).update(notes).set({ body: "x" }).where(notes.id.eq(1)).returning(notes.id).as("chained");

            const refusal = FailureCapture.thrown(() => builders.with(chained).from(chained).toSql(), QueryBuildError);

            expect(refusal.message).toContain("the with-clause member 'chained' cannot carry a WITH clause that writes");
        });

        test("a terminal is refused the same way, and nothing is sent", async () => {
            const { target, recordingBuilders } = recordingHarness();

            const refusal = await FailureCapture.rejection(
                () => recordingBuilders.from(readOfTouched(recordingBuilders).as("outer")).get(),
                QueryBuildError
            );

            expect(refusal.message).toContain("the named query 'outer' cannot carry a WITH clause that writes");
            expect(target.executedStatements).toEqual([]);
        });
    });

    describe("a tagged template splices such a select whole, and cannot see where it stands", () => {
        const compiler = new TaggedSqlCompiler(new PostgresDialect());

        test("as the whole template, its clause stands at the top of the statement", () => {
            const compiled = compiler.compile(new SqlFragment(["", ""], [readOfTouched() as never]));

            expect(compiled.text).toBe(`${TOUCHED} select "touched"."id" as "id" from "touched"`);
        });

        test("inside the template's own SQL it is spliced unrefused, nested where the server refuses it", () => {
            const compiled = compiler.compile(new SqlFragment(["select count(*) from (", ") as moved"], [readOfTouched() as never]));

            expect(compiled.text).toBe(`select count(*) from (${TOUCHED} select "touched"."id" as "id" from "touched") as moved`);
        });

        test("a named query is a row source, so one whose clause writes is refused when the template compiles", () => {
            const refusal = FailureCapture.thrown(
                () => compiler.compile(new SqlFragment(["select * from ", ""], [readOfTouched().as("outer") as never])),
                QueryBuildError
            );

            expect(refusal.message).toContain("the named query 'outer' cannot carry a WITH clause that writes");
        });
    });

    describe("the forms the refusals point at", () => {
        test("with(changed).insert(target) declares the write at the top of the insert", () => {
            const touched = touchedArchive();
            const insert = builders.with(touched).insert(copies).columns(copies.archiveId).from(builders.from(touched).select(touched.id.as("archiveId")));

            expect(insert.toSql().text).toBe(
                `${TOUCHED} insert into "copies" ("archive_id") select "touched"."id" as "archiveId" from "touched"`
            );
        });

        test("with(changed).from(changed) reads what the write returned, at the top of the select", () => {
            expect(readOfTouched().toSql().text).toBe(`${TOUCHED} select "touched"."id" as "c0" from "touched"`);
        });
    });
});
