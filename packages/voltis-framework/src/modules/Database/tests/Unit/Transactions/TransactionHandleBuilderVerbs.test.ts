import { describe, expect, test } from "bun:test";

import { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";
import { FragmentSplicer } from "#voltis/modules/Database/Sql/FragmentSplicer";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RawSqlCompiler } from "#voltis/modules/Database/Sql/RawSqlCompiler";
import { TaggedSqlCompiler } from "#voltis/modules/Database/Sql/TaggedSqlCompiler";
import { buildQueryBuilderServices } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { QueryBuilderServices } from "#voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { TransactionRunner } from "#voltis/modules/Database/Transactions/TransactionRunner";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * A transaction handle can be built without query-builder services —
 * a hand-wired runner, which is how the transaction machinery is
 * tested apart from the builders. Every builder verb on such a handle
 * refuses BY NAME rather than failing later as a null read, because
 * the caller's mistake is a wiring one and the message has to say
 * which surface is missing.
 *
 * The raw verbs are unaffected either way: they compile their own SQL
 * and never touch the builder factory.
 */

const dialect = new PostgresDialect();

function buildHandle(queryBuilderServices: QueryBuilderServices | null): DatabaseTransaction
{
    return new DatabaseTransaction({
        // The refusals fire before either is touched, and a handle
        // that reached them would fail loudly rather than silently.
        session: {} as unknown as TransactionSession,
        runner: {} as unknown as TransactionRunner,
        rawCompiler: new RawSqlCompiler(dialect),
        taggedCompiler: new TaggedSqlCompiler(dialect, new FragmentSplicer(dialect)),
        queryBuilderServices,
    });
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

    throw new Error("expected the verb to throw QueryBuildError, but it returned");
}

describe("a transaction handle built without query-builder services", () => {
    test.each([
        ["from", (handle: DatabaseTransaction): unknown => handle.from(users)],
        ["with", (handle: DatabaseTransaction): unknown => handle.with(...[])],
        ["insert", (handle: DatabaseTransaction): unknown => handle.insert(teams)],
        ["update", (handle: DatabaseTransaction): unknown => handle.update(teams)],
        ["delete", (handle: DatabaseTransaction): unknown => handle.delete(teams)],
        ["merge", (handle: DatabaseTransaction): unknown => handle.merge(teams)],
        ["truncate", (handle: DatabaseTransaction): unknown => handle.truncate(teams)],
    ])("%s() refuses by name, so the missing wiring is what the caller reads", (verbName, callVerb) => {
        const error = captureQueryBuildError(() => callVerb(buildHandle(null)));

        expect(error.message).toContain(`so ${verbName}() is unavailable on it`);
        expect(error.message).toContain("built without query-builder services");
    });

    test("with services wired, the same verbs hand back builders — the refusals above are the absence talking", () => {
        const handle = buildHandle(buildQueryBuilderServices());

        expect(handle.from(users).toSql().text).toContain("from \"users\"");
        expect(handle.insert(teams).values({ name: "core" }).toSql().text).toContain("insert into \"teams\"");
        expect(handle.truncate(teams).toSql().text).toContain("truncate table \"teams\"");
    });
});
