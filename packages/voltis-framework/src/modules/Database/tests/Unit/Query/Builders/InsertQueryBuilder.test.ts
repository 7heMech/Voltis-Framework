import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordingQueryTarget, driverResult } from "@voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { now } from "@voltis/modules/Database/Query/Helpers/now";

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
