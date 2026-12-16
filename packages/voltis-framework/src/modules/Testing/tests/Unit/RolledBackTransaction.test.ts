import { afterEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { RolledBackTransaction } from "#voltis/modules/Testing/Internal/Database/RolledBackTransaction";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `RolledBackTransaction`, which the live cases about a rollback run
 * their work through. A case that reads what a rollback took back must
 * be sure the transaction did roll back, and that its work ran to its
 * end first: if the helper committed, or passed off the work's own
 * failure as the rollback, such a case would pass while showing
 * nothing. Runs over the fake database, which records each statement.
 */

// The manager logs its shutdown, which every case's release reaches.
ensureTestLoggerBootstrapped();

const fakesToRelease: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function fakeDatabase(): FakeDatabase
{
    const database = FakeDatabase.create();

    fakesToRelease.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of fakesToRelease.splice(0))
    {
        await database.release();
    }
});

describe("RolledBackTransaction.run()", () =>
{
    test("runs the work inside a transaction on the connection named, hands back what it returned, and rolls the transaction back, never committing it", async () =>
    {
        const database = fakeDatabase();

        const seenInside = await RolledBackTransaction.run(database.manager, "primary", async (transaction) =>
        {
            await transaction.statement("insert into jobs default values");

            return "what the work saw";
        });

        expect(seenInside).toBe("what the work saw");
        expect(database.statements().map((statement) => [statement.connectionName, statement.text])).toEqual([
            ["primary", "begin"],
            ["primary", "insert into jobs default values"],
            ["primary", "rollback"],
        ]);
    });

    test("a work that fails is not passed off as the rollback: the run fails, naming the work's own failure as its cause", async () =>
    {
        const database = fakeDatabase();
        const workFailure = new Error("The work failed before the rollback was asked for.");

        const failure = await FailureCapture.rejection(
            async () => await RolledBackTransaction.run(database.manager, "primary", async () =>
            {
                throw workFailure;
            }),
            Error
        );

        expect(failure.message).toBe("The transaction on 'primary' that RolledBackTransaction was to roll back ended with another failure.");
        expect(failure.cause).toBe(workFailure);
    });
});
