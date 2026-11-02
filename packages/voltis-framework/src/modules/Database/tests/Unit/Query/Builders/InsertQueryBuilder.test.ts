import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, articles, posts, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";

/**
 * The insert builder. Two guards carry the weight: `values()` refuses
 * `undefined` because omitting a key and supplying nothing mean
 * DIFFERENT things (the column's default versus a bug), and
 * `withSelect()` owns the encrypted-column refusal because it is the
 * seam every route to an insert-select passes through — a guard one
 * call upstream would only be as strong as the caller's choice of
 * entry point.
 */

function harness(): { readonly target: RecordingQueryTarget; readonly builders: QueryBuilderFactory }
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult([], []));

    return { target, builders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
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

    throw new Error("expected the call to reject, but it resolved");
}

/**
 * An encrypted column beside a generated one, for the order of the
 * two `withSelect()` guards — the shared schema keeps its encrypted
 * columns on tables with no generated column.
 */
const drafts = table("drafts", {
    id: integer().identity(),
    secret: text().encrypted(),
    body: text(),
});

describe("InsertQueryBuilder", () => {
    describe("values()", () => {
        test("one row's columns are the keys it supplied, in first-appearance order", () => {
            const { builders } = harness();

            expect(builders.insert(teams).values({ name: "core", journal: "note" }).toSql().text)
                .toBe("insert into \"teams\" (\"name\", \"journal\") values ($1, $2)");
        });

        test("several rows share one column list, taken from the FIRST row's keys", () => {
            const { builders } = harness();

            expect(builders.insert(teams).values([{ name: "a" }, { name: "b" }]).toSql().parameters).toEqual(["a", "b"]);
        });

        test("an omitted key leaves the column to its database default rather than binding null", () => {
            const { builders } = harness();

            expect(builders.insert(archive).values({ email: "a", createdAt: now() }).toSql().text)
                .not.toContain("\"plan\"");
        });

        test("undefined is refused, naming the column and BOTH honest alternatives", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(teams).values({ name: undefined as never }));

            expect(error.message).toContain("values() sets 'name' to undefined — undefined is never a value");
            expect(error.message).toContain("omit the key to leave the column to its default, or bind null");
        });

        test("a property the table does not declare is refused by the table itself", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.insert(teams).values({ nope: 1 } as never)).message)
                .toContain("table 'teams' (as 'teams') declares no column 'nope'");
        });

        test("an empty row — an object naming no column — is refused: there is nothing to insert", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.insert(teams).values({} as never)).message)
                .toContain("values() needs at least one column — an empty row has nothing to insert");
        });

        test("an empty row list is refused — an insert with no rows is a question nobody asked", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.insert(teams).values([])).message)
                .toContain("values() needs at least one row");
        });

        test("a second values() is refused — every row goes in ONE call so the column list is decidable", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(teams).values({ name: "a" }).values({ name: "b" } as never));

            expect(error.message).toContain("the insert already has its rows; pass every row in one values() call");
        });

        test("an encrypted column's plaintext binds carrying its cipher facts, for the boundary to encrypt", () => {
            const { builders } = harness();

            expect(builders.insert(teams).values({ name: "a", journal: "secret" }).toSql().encryptedParameters)
                .toEqual([{ index: 2, encryption: { purpose: "database.column:teams.journal", plaintextKind: "text" } }]);
        });
    });

    describe("columns().from(select)", () => {
        test("an empty column list is refused", () => {
            // The type layer already rules the empty call out; this is
            // the runtime half of the doubled refusal.
            const { builders } = harness();
            const insert = builders.insert(teams) as never as { columns(): unknown };

            expect(captureQueryBuildError(() => insert.columns()).message)
                .toContain("columns() needs at least one column");
        });

        test("a column of another table is refused, naming both", () => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.insert(teams).columns(users.email as never)).message)
                .toContain("columns() takes columns of 'teams' — received a column of 'users'");
        });

        test("the select must produce exactly the listed columns, in order — the insert is POSITIONAL", () => {
            const { builders } = harness();
            // The arity mismatch is a type error too; this pins the
            // runtime half, which is what a plain-JavaScript caller meets.
            const step = builders.insert(teams).columns(teams.name) as never as { from(select: unknown): unknown };
            const error = captureQueryBuildError(() => step.from(builders.from(archive).select(archive.email, archive.plan)));

            expect(error.message).toContain("inserts positionally, so the select must produce exactly the listed columns in order");
            expect(error.message).toContain("listed [name]");
        });
    });

    describe("withSelect() owns both guards, for every caller", () => {
        test("Regression: an encrypted target column is refused at the SEAM, not one call upstream", () => {
            // `withSelect` is public and reachable directly, so a guard
            // living only in `columns().from()` would let a direct call
            // write the select's rows into the column in the clear.
            const { builders } = harness();
            const selectNode = builders.from(archive).select(archive.email).toSelectNode();
            const error = captureQueryBuildError(() => builders.insert(teams).withSelect(["journal"], selectNode as never, []));

            expect(error.message).toContain("cannot fill the encrypted column 'journal'");
            expect(error.message).toContain("insert the rows with values() instead");
        });

        test("a second source is refused at the same seam", () => {
            const { builders } = harness();
            const selectNode = builders.from(archive).select(archive.email).toSelectNode();
            const error = captureQueryBuildError(() =>
                builders.insert(teams).values({ name: "a" }).withSelect(["name"], selectNode as never, [])
            );

            expect(error.message).toContain("the insert already has its rows");
        });
    });

    describe("on conflict", () => {
        test("Regression: an ENCRYPTED column is refused as an onConflict() target — a unique index over randomised ciphertext never collides, so the arm would never fire", () => {
            const { builders } = harness();
            const insert = builders.insert(users).values({ email: "a", journal: "s" } as never);

            expect(captureQueryBuildError(() => insert.onConflict(users.journal as never)).message).toContain(
                "onConflict() cannot target the encrypted column 'journal' of 'users' — ciphertext is randomised per encryption, " +
                "so equal plaintexts never collide on a unique index and the arm would never fire; keep a deterministic searchable " +
                "column beside it, such as a keyed digest of the plaintext, and name that instead"
            );

            // Judged per column: a plaintext column beside it does not smuggle it through, and alone it is fine.
            expect(captureQueryBuildError(() => insert.onConflict(users.email, users.journal as never)).message).toContain("cannot target the encrypted column 'journal'");
            expect(insert.onConflict(users.email).doNothing().toSql().text).toContain("on conflict (\"email\") do nothing");
        });

        test("onConflict() with no column is refused, pointing at the bare form", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(teams).values({ name: "a" }).onConflict());

            expect(error.message).toContain("onConflict() needs at least one column — use onConflictDoNothing() for the bare form");
        });

        test("a second on conflict clause is refused — an insert takes one, whichever form declared the first", () => {
            const { builders } = harness();
            const withArm = builders.insert(teams).values({ name: "a" }).onConflict(teams.id).doNothing();

            expect(captureQueryBuildError(() => withArm.onConflictDoNothing()).message).toContain("an insert takes one on conflict clause");
            expect(captureQueryBuildError(() => withArm.onConflict(teams.id).doNothing()).message).toContain("an insert takes one on conflict clause");
        });

        test.each([
            ["an empty constraint name", ""],
            ["a name holding NUL", "a\x00b"],
        ])("onConflictOnConstraint() with %s is refused", (_label, name) => {
            const { builders } = harness();

            expect(captureQueryBuildError(() => builders.insert(teams).values({ name: "a" }).onConflictOnConstraint(name)).message)
                .toContain("onConflictOnConstraint() needs a non-empty constraint name without NUL characters");
        });
    });

    describe("an insert with no source", () => {
        // `toSql()` on a sourceless insert is the grammar's refusal, not
        // the builder's; the builder's own guard sits on its terminals,
        // so both are pinned here and neither reaches the target.
        const SOURCELESS_REFUSAL = "an insert needs values(...) or columns(...).from(select) before it can run";

        test("returning() refuses before the read terminals are reachable — neither rows nor a select is anything to return from", () => {
            const { target, builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(teams).returning());

            expect(error.message).toContain(SOURCELESS_REFUSAL);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("execute() refuses with the same guard, as a rejection, and nothing reaches the target", async () => {
            const { target, builders } = harness();
            const error = await captureRejection(() => builders.insert(teams).execute());

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain(SOURCELESS_REFUSAL);
            expect(target.executedStatements).toHaveLength(0);
        });
    });

    describe("execution", () => {
        test("execute() declares the WRITE side", async () => {
            const { target, builders } = harness();

            await builders.insert(teams).values({ name: "a" }).execute();

            expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Write);
        });

        test("execute() answers the affected count, and zero when the driver reports none", async () => {
            const target = new RecordingQueryTarget();

            target.scriptDefaultResult(driverResult([], [], 2));

            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies(target));

            expect(await builders.insert(teams).values({ name: "a" }).execute()).toBe(2);
        });

        test("returning() also declares the write side — a returning insert is still an insert", async () => {
            const { target, builders } = harness();

            await builders.insert(teams).values({ name: "a" }).returning().get();

            expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Write);
        });
    });
});

describe("InsertQueryBuilder — a generated column has no insert key", () => {
    // `articles.id` is an identity generated always and `articles.slug`
    // a stored generation expression; `articles.legacyNumber` is an
    // identity generated BY DEFAULT, which an insert may still supply.
    // Every refused call casts the row or the column reference because
    // the type level already rules it out; the type-tier negatives are
    // pinned in the write-shape type file.
    const GENERATED_REFUSAL = "the database generates its value; omit the key and read it back with returning()";

    describe("values()", () => {
        test("a row naming an identity column generated always is refused, naming the column, the table and the way to read it back", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(articles).values({ id: 1, title: "t" } as never));

            expect(error.message).toContain(`values() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("a generated column named by ANY row is refused — every row binds every column any row names", () => {
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(articles).values([{ title: "a" }, { title: "b", slug: "x" }] as never));

            expect(error.message).toContain(`values() cannot set 'slug' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("an identity column generated BY DEFAULT is supplied like any other column", () => {
            const { builders } = harness();
            const insert = builders.insert(articles).values({ legacyNumber: 9, title: "t" });

            expect(insert.node.columns).toEqual(["legacy_number", "title"]);
            expect(insert.toSql().parameters).toEqual([9, "t"]);
        });
    });

    describe("columns()", () => {
        test("listing an identity column generated always is refused at the call, before any select is seen", () => {
            // The cast reaches the runtime refusal past `WritableColumnOfTarget`.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(articles).columns(articles.id as never));

            expect(error.message).toContain(`columns() cannot set 'id' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("a column of another table reports the foreign refusal FIRST, even when the property is generated on the target", () => {
            // `users.id` shares its property name with the generated
            // `articles.id`, so a writability check run first would
            // report the generated refusal instead.
            const { builders } = harness();
            const error = captureQueryBuildError(() => builders.insert(articles).columns(users.id as never));

            expect(error.message).toContain("columns() takes columns of 'articles' — received a column of 'users'");
            expect(error.message).not.toContain(GENERATED_REFUSAL);
        });

        test("a writable column beside the generated ones fills from a select", () => {
            const { builders } = harness();
            const insert = builders.insert(articles).columns(articles.title).from(builders.from(posts).select(posts.title));

            expect(insert.node.columns).toEqual(["title"]);
            expect(insert.node.select).not.toBeNull();
            expect(insert.node.rows).toBeNull();
        });
    });

    describe("withSelect() owns the generated-column guard for every caller", () => {
        test.each([
            ["an identity column generated always", "article_id", "id"],
            ["a column with a generation expression", "slug", "slug"],
        ])("%s listed by its SQL name is refused under its PROPERTY name — the message reads as the declaration does", (_label, columnName, propertyName) => {
            const { builders } = harness();
            const selectNode = builders.from(posts).select(posts.title).toSelectNode();
            const error = captureQueryBuildError(() => builders.insert(articles).withSelect([columnName], selectNode as never, []));

            expect(error.message).toContain(`columns(...).from(select) cannot set '${propertyName}' of 'articles' — ${GENERATED_REFUSAL}`);
        });

        test("an encrypted column is judged BEFORE a generated one, whatever order the list names them in", () => {
            const { builders } = harness();
            const selectNode = builders.from(posts).select(posts.title).toSelectNode();
            const error = captureQueryBuildError(() => builders.insert(drafts).withSelect(["id", "secret"], selectNode as never, []));

            expect(error.message).toContain("columns(...).from(select) cannot fill the encrypted column 'secret'");
            expect(error.message).not.toContain(GENERATED_REFUSAL);
        });
    });

    describe("onConflict()", () => {
        test("an identity key is a legitimate conflict target — the arm names the key the insert could never supply", () => {
            const { builders } = harness();
            const insert = builders.insert(articles).values({ title: "t" }).onConflict(articles.id).doNothing();

            expect(insert.node.onConflict).toEqual({
                kind: "on_conflict",
                target: { kind: "columns", columns: ["article_id"] },
                action: { kind: "do_nothing" },
            });
        });
    });
});

describe("InsertQueryBuilder — the 65,535 parameters one statement can bind", () => {
    // The grammar owns the count and its message; these cases pin that
    // every way an insert runs meets it before reaching the target.
    const ONE_PAST_THE_LIMIT_REFUSAL = "the statement binds 65536 parameters, more than the 65535 one PostgreSQL statement can carry";

    /** `count` new teams, each binding one parameter: its name. */
    function teamRows(count: number): readonly { readonly name: string }[]
    {
        return Array.from({ length: count }, (_, index) => ({ name: `team ${index + 1}` }));
    }

    test("an insert binding exactly 65,535 parameters runs: execute() hands the target every parameter", async () => {
        const { target, builders } = harness();

        await builders.insert(teams).values(teamRows(65_535)).execute();

        expect(target.executedStatements.map((execution) => execution.statement.parameters.length)).toEqual([65_535]);
    });

    test.each<[string, (insert: InsertQueryBuilder<typeof teams>) => Promise<unknown>]>([
        ["execute()", async (insert) => await insert.execute()],
        ["returning().get()", async (insert) => await insert.returning().get()],
        ["returning().first()", async (insert) => await insert.returning().first()],
        ["returning(column).value()", async (insert) => await insert.returning(teams.id).value()],
        ["explain()", async (insert) => await insert.explain()],
    ])("Regression: %s refuses an insert one parameter past the limit with QueryBuildError, and nothing reaches the target", async (_terminal, runInsert) => {
        const { target, builders } = harness();
        const refusal = await captureRejection(async () => await runInsert(builders.insert(teams).values(teamRows(65_536))));

        expect(refusal).toBeInstanceOf(QueryBuildError);
        expect(refusal.message).toContain(ONE_PAST_THE_LIMIT_REFUSAL);
        expect(target.executedStatements).toHaveLength(0);
    });
});
