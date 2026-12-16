import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { exists } from "#voltis/modules/Database/Query/Helpers/exists";
import { recursive } from "#voltis/modules/Database/Query/Helpers/recursive";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RecordingQueryTarget, driverResult } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, authors, books, reviews } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { AfterSelect, FromState } from "#voltis/modules/Database/Query/Builders/Types/SelectQueryTransitions";
import type { SelectQueryBuilder } from "#voltis/modules/Database/Query/Builders/SelectQueryBuilder";

/**
 * The read filter for tables declaring the `softDeletes` option, as a
 * select compiles it: each soft-delete source hides its retired rows
 * in WHERE, a joined one in its join's ON too, so a retired row never
 * matches and never stops a live row from being filled with nulls;
 * `onlyTrashed()` keeps only retired rows, telling a null-extended row
 * from a retired one by its primary key; `withTrashed()` lifts the
 * filter, for every source or for the ones it names by alias. The
 * filter is added when the statement is read out, so every way a
 * select leaves its builder carries it, and the statement is kept, so
 * every read of one builder is the same object.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

/** The statement from its FROM clause on: the projection is the same in every case here, and the filter lives after it. */
function fromClauseOf(builder: { toSql(): CompiledStatement }): string
{
    const text = builder.toSql().text;
    const fromAt = text.indexOf(" from \"");

    if (fromAt === -1)
    {
        throw new Error(`the statement has no FROM clause: ${text}`);
    }

    return text.slice(fromAt + 1);
}

/** A recording target that answers a count, an exists and an explain, and every other statement with `defaultRows`. */
function recordingTarget(defaultRows: readonly DatabaseRow[]): RecordingQueryTarget
{
    const target = new RecordingQueryTarget();

    target.scriptResultFor("explain", driverResult([{ "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan" } }] } as never], ["QUERY PLAN"]));
    target.scriptResultFor("count(", driverResult([{ c0: "0" }], ["c0"]));
    target.scriptResultFor("exists (", driverResult([{ c0: false }], ["c0"]));
    target.scriptDefaultResult(driverResult(defaultRows));

    return target;
}

/** Every statement a target was asked to run or to stream. */
function statementsSentTo(target: RecordingQueryTarget): readonly string[]
{
    return [
        ...target.executedStatements.map((execution) => execution.statement.text),
        ...target.openedStreams.map((stream) => stream.statement.text),
    ];
}

/** The ids of `authors`: a side of a set operation. */
function authorIds(): SelectQueryBuilder<AfterSelect<FromState<typeof authors>, [typeof authors.id]>>
{
    return builders.from(authors).select(authors.id);
}

const AUTHORS_LIVE = "\"authors\".\"deleted_at\" is null";
const BOOKS_JOIN = "\"books\".\"author_id\" = \"authors\".\"id\"";

type ReadOfAuthors = (readBuilders: QueryBuilderFactory, lifted: boolean) => Promise<unknown>;

/** A select over `authors`, lifted with `withTrashed()` when asked. */
function authorsFrom(readBuilders: QueryBuilderFactory, lifted: boolean): SelectQueryBuilder<FromState<typeof authors>>
{
    const select = readBuilders.from(authors);

    return lifted ? select.withTrashed() : select;
}

/** Each outward read, with the rows its target answers and how many statements it sends. */
const OUTWARD_READS: readonly (readonly [string, ReadOfAuthors, readonly DatabaseRow[], number])[] = [
    ["get()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).get(), [], 1],
    ["first()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).first(), [], 1],
    ["firstOrFail()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).firstOrFail(), [{ c0: 1, c1: "Ada", c2: null }], 1],
    ["value()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).value(authors.name), [{ c0: "Ada" }], 1],
    ["pluck()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).pluck(authors.name), [], 1],
    ["count()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).count(), [], 1],
    ["exists()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).exists(), [], 1],
    ["notExists()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).notExists(), [], 1],
    ["stream()", async (readBuilders, lifted) => authorsFrom(readBuilders, lifted).stream(), [], 1],
    ["paginate()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).orderBy(authors.id.asc()).paginate({ size: 2 }), [], 1],
    [
        "paginateByOffset() with its total",
        (readBuilders, lifted) => authorsFrom(readBuilders, lifted).orderBy(authors.id.asc()).paginateByOffset({ page: 1, size: 2, withTotal: true }),
        [],
        2,
    ],
    [
        "chunk()",
        async (readBuilders, lifted) =>
        {
            for await (const batch of authorsFrom(readBuilders, lifted).chunk(2, { by: [authors.id] }))
            {
                return batch;
            }

            return null;
        },
        [],
        1,
    ],
    ["explain()", (readBuilders, lifted) => authorsFrom(readBuilders, lifted).explain(), [], 1],
];

describe("SelectQueryBuilder — the soft-delete read filter", () => {
    describe("where the filter goes", () => {
        test("a soft-delete source is filtered in WHERE by its column IS NULL", () => {
            expect(fromClauseOf(builders.from(authors))).toBe(`from "authors" where ${AUTHORS_LIVE}`);
        });

        test("a table without the option is read as written", () => {
            expect(fromClauseOf(builders.from(archive))).toBe("from \"archive\"");
        });

        test.each([
            ["an inner", "inner", builders.from(authors).innerJoin(books, books.authorId.eq(authors.id))],
            ["a left", "left", builders.from(authors).leftJoin(books, books.authorId.eq(authors.id))],
        ])("%s join's source is filtered in its ON as well as in WHERE, so a retired row never matches", (_description, keyword, select) => {
            expect(fromClauseOf(select)).toBe(
                `from "authors" ${keyword} join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is null ` +
                `where ${AUTHORS_LIVE} and "books"."deleted_at" is null`
            );
        });

        test.each([
            ["a right", "right", builders.from(authors).rightJoin(books, books.authorId.eq(authors.id))],
            ["a full", "full", builders.from(authors).fullJoin(books, books.authorId.eq(authors.id))],
        ])("%s join's ON also carries the filter of the source it fills with nulls", (_description, keyword, select) => {
            expect(fromClauseOf(select)).toBe(
                `from "authors" ${keyword} join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is null and ${AUTHORS_LIVE} ` +
                `where ${AUTHORS_LIVE} and "books"."deleted_at" is null`
            );
        });

        test("a cross join has no ON, so its source is filtered in WHERE alone", () => {
            expect(fromClauseOf(builders.from(authors).crossJoin(books))).toBe(
                `from "authors" cross join "books" where ${AUTHORS_LIVE} and "books"."deleted_at" is null`
            );
        });

        test("a right join after another join carries every earlier source's filter in its ON, since it can fill them all with nulls", () => {
            const select = builders.from(authors)
                .innerJoin(books, books.authorId.eq(authors.id))
                .rightJoin(reviews, reviews.bookId.eq(books.id));

            expect(fromClauseOf(select)).toBe(
                `from "authors" inner join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is null ` +
                "right join \"reviews\" on \"reviews\".\"book_id\" = \"books\".\"id\" and \"reviews\".\"deleted_at\" is null " +
                `and ${AUTHORS_LIVE} and "books"."deleted_at" is null ` +
                `where ${AUTHORS_LIVE} and "books"."deleted_at" is null and "reviews"."deleted_at" is null`
            );
        });
    });

    describe("onlyTrashed() keeps only retired rows", () => {
        test("the ON copies hold IS NOT NULL, and a source a join can fill with nulls keeps those rows by its primary key", () => {
            const select = builders.from(authors).leftJoin(books, books.authorId.eq(authors.id)).onlyTrashed();

            expect(fromClauseOf(select)).toBe(
                `from "authors" left join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is not null ` +
                "where \"authors\".\"deleted_at\" is not null and (\"books\".\"id\" is null or \"books\".\"deleted_at\" is not null)"
            );
        });

        test("under a right join the source before it is the one filled with nulls, so it takes the primary-key form", () => {
            const select = builders.from(authors).rightJoin(books, books.authorId.eq(authors.id)).onlyTrashed();

            expect(fromClauseOf(select)).toBe(
                `from "authors" right join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is not null and "authors"."deleted_at" is not null ` +
                "where (\"authors\".\"id\" is null or \"authors\".\"deleted_at\" is not null) and \"books\".\"deleted_at\" is not null"
            );
        });

        test("a source no join can fill with nulls is filtered by IS NOT NULL alone", () => {
            expect(fromClauseOf(builders.from(authors).onlyTrashed())).toBe("from \"authors\" where \"authors\".\"deleted_at\" is not null");
        });

        test("a source with no primary key is refused where a join can fill it with nulls: nothing would tell a null-extended row from a retired one", () => {
            const refusal = FailureCapture.thrown(
                () => builders.from(books).leftJoin(reviews, reviews.bookId.eq(books.id)).onlyTrashed().toSql(),
                QueryBuildError
            );

            expect(refusal.message).toContain("onlyTrashed() cannot filter 'reviews' here");
            expect(refusal.message).toContain("needs the table's primary key, which it does not declare");
        });

        test("the same source is accepted where no join can fill it with nulls", () => {
            const select = builders.from(books).innerJoin(reviews, reviews.bookId.eq(books.id)).onlyTrashed();

            expect(fromClauseOf(select)).toBe(
                "from \"books\" inner join \"reviews\" on \"reviews\".\"book_id\" = \"books\".\"id\" and \"reviews\".\"deleted_at\" is not null " +
                "where \"books\".\"deleted_at\" is not null and \"reviews\".\"deleted_at\" is not null"
            );
        });
    });

    describe("withTrashed() and onlyTrashed() with no table named", () => {
        test("withTrashed() lifts the filter from every soft-delete source the statement reads", () => {
            const select = builders.from(authors).innerJoin(books, books.authorId.eq(authors.id)).withTrashed();

            expect(fromClauseOf(select)).toBe(`from "authors" inner join "books" on ${BOOKS_JOIN}`);
        });

        test("withTrashed() changes nothing in a statement with no soft-delete source", () => {
            expect(builders.from(archive).withTrashed().toSql()).toEqual(builders.from(archive).toSql());
        });

        // Regression: it did nothing there, so a read asked for only
        // retired rows got every row.
        test("onlyTrashed() on a statement that reads no soft-delete table is refused when the statement is built, never at the call, and sends nothing", async () => {
            const target = recordingTarget([]);
            const recordingBuilders = new QueryBuilderFactory(buildQueryBuilderDependencies(target));
            const askedForRetiredRows = recordingBuilders.from(archive).onlyTrashed();

            const builtRefusal = FailureCapture.thrown(() => askedForRetiredRows.toSql(), QueryBuildError);
            const readRefusal = await FailureCapture.rejection(async () => await askedForRetiredRows.get(), QueryBuildError);

            for (const refusal of [builtRefusal, readRefusal])
            {
                expect(refusal.message).toContain(
                    "onlyTrashed() works on retired rows, and this statement reads no table that declares the softDeletes option, so " +
                    "none of its rows is ever retired"
                );
            }

            expect(statementsSentTo(target)).toEqual([]);
        });

        test("a soft-delete table joined after the call is read, so the statement is accepted", () => {
            const select = builders.from(archive).onlyTrashed().innerJoin(authors, authors.id.eq(archive.teamId));

            expect(fromClauseOf(select)).toBe(
                "from \"archive\" inner join \"authors\" on \"authors\".\"id\" = \"archive\".\"team_id\" and \"authors\".\"deleted_at\" is not null " +
                "where \"authors\".\"deleted_at\" is not null"
            );
        });

        test("a soft-delete table read only inside a named query does not count, since the opt-out never reaches into it, and the refusal points there", () => {
            const listed = builders.from(authors).select(authors.id).as("listed");
            const refusal = FailureCapture.thrown(() => builders.from(listed).onlyTrashed().toSql(), QueryBuildError);

            expect(refusal.message).toContain("a subquery, a named query or a CTE body takes onlyTrashed() on its own builder");
            expect(builders.from(builders.from(authors).select(authors.id).onlyTrashed().as("retired")).toSql().text).toBe(
                'select "retired"."id" as "c0" from (select "authors"."id" as "id" from "authors" where "authors"."deleted_at" is not null) as "retired"'
            );
        });

        test("a later call naming no table replaces it, so withTrashed() after it is accepted", () => {
            expect(builders.from(archive).onlyTrashed().withTrashed().toSql()).toEqual(builders.from(archive).toSql());
        });
    });

    describe("naming tables", () => {
        test("a named table is lifted alone, and the sources not named keep their filter", () => {
            const select = builders.from(authors).innerJoin(books, books.authorId.eq(authors.id)).withTrashed(books);

            expect(fromClauseOf(select)).toBe(`from "authors" inner join "books" on ${BOOKS_JOIN} where ${AUTHORS_LIVE}`);
        });

        test("a table is named by the alias it stands under, so an alias() is apart from the table it aliases", () => {
            const coauthors = alias(authors, "coauthors");
            const selfJoin = builders.from(authors).innerJoin(coauthors, coauthors.id.eq(authors.id));

            expect(fromClauseOf(selfJoin.withTrashed(coauthors))).toBe(
                `from "authors" inner join "authors" as "coauthors" on "coauthors"."id" = "authors"."id" where ${AUTHORS_LIVE}`
            );
            expect(fromClauseOf(selfJoin.withTrashed(authors))).toBe(
                "from \"authors\" inner join \"authors\" as \"coauthors\" on \"coauthors\".\"id\" = \"authors\".\"id\" " +
                "and \"coauthors\".\"deleted_at\" is null where \"coauthors\".\"deleted_at\" is null"
            );
        });

        test("the last call to name a source wins for it, a call naming no table replacing every earlier one", () => {
            const joined = builders.from(authors).innerJoin(books, books.authorId.eq(authors.id));

            expect(fromClauseOf(joined.onlyTrashed().withTrashed(books))).toBe(
                `from "authors" inner join "books" on ${BOOKS_JOIN} where "authors"."deleted_at" is not null`
            );
            expect(fromClauseOf(joined.withTrashed(books).onlyTrashed())).toBe(
                `from "authors" inner join "books" on ${BOOKS_JOIN} and "books"."deleted_at" is not null ` +
                "where \"authors\".\"deleted_at\" is not null and \"books\".\"deleted_at\" is not null"
            );
        });

        test("a source joined after the call that names it still counts", () => {
            const select = builders.from(authors).withTrashed(books).innerJoin(books, books.authorId.eq(authors.id));

            expect(fromClauseOf(select)).toBe(`from "authors" inner join "books" on ${BOOKS_JOIN} where ${AUTHORS_LIVE}`);
        });

        test.each([
            ["withTrashed()", () => builders.from(authors).withTrashed(books)],
            ["onlyTrashed()", () => builders.from(authors).onlyTrashed(books)],
        ])("%s naming a table the statement does not read is refused when the statement is built, never at the call", (verb, nameUnread) => {
            const named = nameUnread();
            const refusal = FailureCapture.thrown(() => named.toSql(), QueryBuildError);

            expect(refusal.message).toContain(`${verb} names 'books', which this statement does not read as a soft-delete source`);
        });

        test.each([
            ["withTrashed()", () => builders.from(authors).withTrashed(archive)],
            ["onlyTrashed()", () => builders.from(authors).onlyTrashed(archive)],
        ])("%s naming a table without the option is refused at the call", (verb, nameWithoutOption) => {
            const refusal = FailureCapture.thrown(nameWithoutOption, QueryBuildError);

            expect(refusal.message).toContain(`${verb} names 'archive', whose table() declares no softDeletes option`);
        });
    });

    describe("set operations", () => {
        test.each([
            ["withTrashed()", (compound: ReturnType<typeof authorIds>) => compound.withTrashed()],
            ["onlyTrashed()", (compound: ReturnType<typeof authorIds>) => compound.onlyTrashed()],
        ])("a compound refuses %s: each side is a select of its own and carries its own filter", (verb, optOut) => {
            const refusal = FailureCapture.thrown(() => optOut(authorIds().union(authorIds())), QueryBuildError);

            expect(refusal.message).toContain(`${verb} applies to a select — a set operation takes only ordering, limit and offset`);
        });

        test("each side keeps its own filter or its own opt-out", () => {
            expect(authorIds().union(authorIds().withTrashed()).toSql().text).toBe(
                `(select "authors"."id" as "c0" from "authors" where ${AUTHORS_LIVE}) union (select "authors"."id" as "c0" from "authors")`
            );
        });
    });

    describe("an opt-out and the builders around it", () => {
        test("a builder derived after an opt-out keeps it", () => {
            const select = builders.from(authors).withTrashed().where(authors.id.eq(1)).orderBy(authors.id.asc()).limit(5);

            expect(fromClauseOf(select)).toBe("from \"authors\" where \"authors\".\"id\" = $1 order by \"authors\".\"id\" asc limit $2");
        });

        test("an opt-out after the other clauses still applies, since the filter is added only when the statement is read out", () => {
            const select = builders.from(authors).where(authors.id.eq(1)).withTrashed();

            expect(fromClauseOf(select)).toBe("from \"authors\" where \"authors\".\"id\" = $1");
        });

        test("an opt-out never reaches into a named query or a subquery: each was filtered by its own builder when it was handed over", () => {
            const listed = builders.from(authors).select(authors.id).as("listed");

            expect(builders.from(listed).withTrashed().toSql().text).toBe(
                `select "listed"."id" as "c0" from (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE}) as "listed"`
            );
            expect(builders.from(archive).where(archive.teamId.in(builders.from(authors).select(authors.id).single())).withTrashed().toSql().text)
                .toContain(`in (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE})`);
        });

        test("the builder an opt-out derives from keeps its filter", () => {
            const base = builders.from(authors);

            base.withTrashed();

            expect(fromClauseOf(base)).toBe(`from "authors" where ${AUTHORS_LIVE}`);
        });
    });

    describe("every outward read carries the filter", () => {
        test.each(OUTWARD_READS)("%s sends the filtered statement, and none once withTrashed() lifts it", async (_read, read, defaultRows, expectedStatementCount) => {
            const filteredTarget = recordingTarget(defaultRows);
            const liftedTarget = recordingTarget(defaultRows);

            await read(new QueryBuilderFactory(buildQueryBuilderDependencies(filteredTarget)), false);
            await read(new QueryBuilderFactory(buildQueryBuilderDependencies(liftedTarget)), true);

            const filteredStatements = statementsSentTo(filteredTarget);
            const liftedStatements = statementsSentTo(liftedTarget);

            expect(filteredStatements).toHaveLength(expectedStatementCount);
            expect(filteredStatements.every((text) => text.includes(AUTHORS_LIVE))).toBe(true);
            expect(liftedStatements).toHaveLength(expectedStatementCount);
            expect(liftedStatements.some((text) => text.includes("deleted_at\" is"))).toBe(false);
        });

        test("dump() writes the filtered statement", () => {
            const written: string[] = [];

            builders.from(authors).dump((text) => written.push(text));

            expect(written).toHaveLength(1);
            expect(written[0]).toContain(`from "authors" where ${AUTHORS_LIVE}`);
        });

        test.each([
            [
                "a single-column subquery",
                () => builders.from(archive).where(archive.teamId.in(builders.from(authors).select(authors.id).single())),
                `in (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE})`,
            ],
            [
                "an exists() subquery",
                () => builders.from(archive).where(exists(builders.from(authors).select(authors.id).where(authors.id.eq(archive.teamId)))),
                `exists (select "authors"."id" as "id" from "authors" where "authors"."id" = "archive"."team_id" and ${AUTHORS_LIVE})`,
            ],
            [
                "a named query standing as a source",
                () => builders.from(builders.from(authors).select(authors.id).as("listed")),
                `from (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE}) as "listed"`,
            ],
            [
                "a template splice",
                () => builders.from(archive).where(sql`${archive.teamId} in (${builders.from(authors).select(authors.id)})`),
                `"archive"."team_id" in (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE})`,
            ],
            [
                "an insert's select",
                () => builders.insert(archive).columns(archive.email).from(builders.from(authors).select(authors.name.as("email"))),
                `select "authors"."name" as "email" from "authors" where ${AUTHORS_LIVE}`,
            ],
        ])("%s carries the filter of the builder it came from", (_description, build, expectedFragment) => {
            expect(build().toSql().text).toContain(expectedFragment);
        });

        test("a CTE body carries its builder's filter", () => {
            const listed = builders.from(authors).select(authors.id, authors.name).as("listed");

            expect(builders.with(listed).from(listed).toSql().text).toStartWith(
                `with "listed" as (select "authors"."id" as "id", "authors"."name" as "name" from "authors" where ${AUTHORS_LIVE}) select`
            );
        });

        test("both members of a recursive CTE carry the filter, and the self reference, a CTE, carries none", () => {
            const chain = recursive(
                "chain",
                builders.from(books).select(books.id, books.authorId).where(books.authorId.eq(1)),
                (self) => builders.from(books).innerJoin(self, books.authorId.eq(self.id)).select(books.id, books.authorId)
            );

            expect(builders.with(chain).from(chain).toSql().text).toStartWith(
                "with recursive \"chain\" as ((select \"books\".\"id\" as \"id\", \"books\".\"author_id\" as \"authorId\" from \"books\" " +
                "where \"books\".\"author_id\" = $1 and \"books\".\"deleted_at\" is null) union all " +
                "(select \"books\".\"id\" as \"id\", \"books\".\"author_id\" as \"authorId\" from \"books\" " +
                "inner join \"chain\" on \"books\".\"author_id\" = \"chain\".\"id\" where \"books\".\"deleted_at\" is null)) select"
            );
        });
    });

    describe("the statement is assembled once per builder", () => {
        test("every read of one builder hands back the same statement object", () => {
            const select = builders.from(authors);

            expect(select.node).toBe(select.node);
            expect(select.toSelectNode()).toBe(select.node);
        });

        test("a derived builder assembles its own, with its own clauses and the filter", () => {
            const base = builders.from(authors);
            const narrowed = base.where(authors.id.eq(1));

            expect(narrowed.node).not.toBe(base.node);
            expect(fromClauseOf(narrowed)).toBe(`from "authors" where "authors"."id" = $1 and ${AUTHORS_LIVE}`);
        });

        test("one builder named twice declares one CTE: the reference matches the member only as the same statement object", () => {
            const select = builders.from(authors).select(authors.id);

            expect(builders.with(select.as("listed")).from(select.as("listed")).toSql().text).toStartWith(
                `with "listed" as (select "authors"."id" as "id" from "authors" where ${AUTHORS_LIVE}) select "listed"."id"`
            );
        });
    });
});
