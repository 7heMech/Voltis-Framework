import { describe, expect, test } from "bun:test";
import { AuthPruneOutcome } from "@voltis/modules/Auth/Enums/AuthPruneOutcome";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { PruneAuthTokensJob } from "@voltis/modules/Auth/FrameworkJobs/PruneAuthTokensJob";
import { AuthTokenPruner } from "@voltis/modules/Auth/Internal/AuthTokenPruner";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The prune of auth's expired links and codes, and of the changes of
 * address nobody confirmed in time: what the hourly framework job and
 * `auth:prune` both run, driven through the pruner the module built and
 * through the job as a worker runs it.
 *
 * Every row it deletes already does nothing, since every read checks
 * its age, so the prune frees space and removes an address nobody
 * confirmed. These cases pin which rows each statement deletes and by
 * which age, each age being the app's own setting judged by the
 * database's clock, what the prune reports, an app that never configured
 * auth, a table that does not exist, and the job's own settings.
 */

const CODES_TABLE = "email_verification_codes";

/** The key the job is registered under, which a scheduled run names it by. */
const JOB_KEY = "voltis#PruneAuthTokensJob";

/** The pruner the module built, which the job and the command run. */
async function prunerOf(wiring: AuthTestWiring): Promise<AuthTokenPruner>
{
    // The container only uses the class as a lookup token, as the module's own registration does.
    return await wiring.container.resolve(AuthTokenPruner as unknown as ServiceConstructor<AuthTokenPruner>);
}

/** The DELETE of the codes table whose purpose is `purpose`, and whose text holds `conditionText`; fails naming how many there were otherwise. */
function codeDeleteFor(wiring: AuthTestWiring, purpose: VerificationCodePurpose, conditionText: string): FakeOrmStatement
{
    const matching = wiring.database.statements().filter((statement) =>
        statement.text.startsWith(`delete from "${CODES_TABLE}"`) && statement.parameters[0] === purpose && statement.text.includes(conditionText)
    );
    const [onlyMatch] = matching;

    if (onlyMatch === undefined || matching.length !== 1)
    {
        throw new Error(`Expected one DELETE of ${purpose} rows holding '${conditionText}', and ${String(matching.length)} were sent.`);
    }

    return onlyMatch;
}

/** Has the next DELETE whose text holds `textFragment` answer that it deleted `deletedCount` rows. */
function answerDeletedCount(wiring: AuthTestWiring, textFragment: string, deletedCount: number): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(textFragment, (answer) => ({ ...answer, affectedCount: deletedCount }));
}

/** The error Postgres gives a statement that names a table it does not have. */
function undefinedTableFailure(tableName: string): QueryExecutionError
{
    return new QueryExecutionError(`relation "${tableName}" does not exist`, { sqlState: "42P01", sql: "the statement", parameterCount: 0 });
}

/** Runs one attempt at the prune job as a scheduled run hands it to a worker. */
async function runPruneJob(wiring: AuthTestWiring): Promise<JobAttemptResult>
{
    const kernel = JobKernelHarness.kernelOver(wiring.container, { frameworkJobs: await wiring.container.resolve(FrameworkJobRegistry) });

    return await kernel.runAttempt(JobKernelHarness.attemptAt(JOB_KEY, { kind: "framework", payload: null, maxAttempts: 1 }));
}

/** A wiring whose auth config is the default with `ages` over it. */
async function wiringWithAges(ages: AuthTestWiringOptions["auth"] = {}): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({ auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, ...ages } });
}

AuthTestWiring.installIsolation();

describe("AuthTokenPruner.prune() — what goes, and by which age", () =>
{
    test("a verification code goes once it has expired by the database's clock, and is kept while it works", async () =>
    {
        const wiring = await wiringWithAges();

        await (await prunerOf(wiring)).prune();

        const expiredCodes = codeDeleteFor(wiring, VerificationCodePurpose.VerifyCurrentAddress, '"expires_at" <= now()');

        expect(expiredCodes.text).toBe(
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."expires_at" <= now()`
        );
    });

    test("an unsent code's row goes once a code's life has passed since it was asked for, so a page can say what happened until then", async () =>
    {
        const wiring = await wiringWithAges({ verification: { codeExpiry: Duration.ofMinutes(20) } });

        await (await prunerOf(wiring)).prune();

        const unsentCodes = codeDeleteFor(wiring, VerificationCodePurpose.VerifyCurrentAddress, '"send_failed_at" is not null');

        expect(unsentCodes.text).toBe(
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."send_failed_at" is not null ` +
            `and "${CODES_TABLE}"."created_at" <= (now() - $2::interval)`
        );
        expect(unsentCodes.parameters[1]).toBe("PT1200S");
    });

    test("a change of address goes once it has waited auth.emailChange.pendingExpiry since it was asked for, judged by its age and never by its code's expiry", async () =>
    {
        // A change 47 hours old whose code has run out is therefore still
        // kept: nothing here reads its expiry.
        const wiring = await wiringWithAges({ emailChange: { pendingExpiry: Duration.ofHours(48) } });

        await (await prunerOf(wiring)).prune();

        const expiredChanges = codeDeleteFor(wiring, VerificationCodePurpose.ProveNewAddress, '"created_at" <=');

        expect(expiredChanges.text).toBe(
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."created_at" <= (now() - $2::interval)`
        );
        expect(expiredChanges.parameters[1]).toBe("PT172800S");
    });

    test("what a cancelled change left goes once the gap between codes has passed since its code was asked for, and holds the gap until then", async () =>
    {
        const wiring = await wiringWithAges({ verification: { resendAfter: Duration.ofMinutes(5) } });

        await (await prunerOf(wiring)).prune();

        const cancelledChanges = codeDeleteFor(wiring, VerificationCodePurpose.CancelledAddressChange, '"created_at" <=');

        expect(cancelledChanges.text).toBe(
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."created_at" <= (now() - $2::interval)`
        );
        expect(cancelledChanges.parameters[1]).toBe("PT300S");
    });

    test("the links of both kinds go once their expiry has passed by the database's clock", async () =>
    {
        const wiring = await wiringWithAges();

        await (await prunerOf(wiring)).prune();

        expect(wiring.database.statements().filter((statement) => statement.text.includes("_links") || statement.text.includes("reset_tokens"))
            .map((statement) => statement.text)).toEqual([
            'delete from "reset_tokens" where "reset_tokens"."expires_at" <= now()',
            'delete from "magic_login_links" where "magic_login_links"."expires_at" <= now()',
        ]);
    });

    test("it deletes and nothing else: no row is read or rewritten", async () =>
    {
        const wiring = await wiringWithAges();

        await (await prunerOf(wiring)).prune();

        expect(wiring.database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(Array.from({ length: 6 }, () => "delete"));
    });
});

describe("AuthTokenPruner.prune() — what it reports", () =>
{
    test("it says what it deleted: the links of both kinds together, and the codes with the changes of address among them", async () =>
    {
        const wiring = await wiringWithAges();

        answerDeletedCount(wiring, 'delete from "reset_tokens"', 2);
        answerDeletedCount(wiring, 'delete from "magic_login_links"', 3);
        answerDeletedCount(wiring, `"${CODES_TABLE}"."expires_at" <= now()`, 4);
        answerDeletedCount(wiring, `"${CODES_TABLE}"."send_failed_at" is not null`, 1);
        wiring.database.reshapeAnswerToNextStatementContaining(`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."created_at"`, (answer) => ({ ...answer, affectedCount: 5 }));
        wiring.database.reshapeAnswerToNextStatementContaining(`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."purpose" = $1 and "${CODES_TABLE}"."created_at"`, (answer) => ({ ...answer, affectedCount: 6 }));

        expect(await (await prunerOf(wiring)).prune()).toEqual({ outcome: AuthPruneOutcome.Pruned, deletedLinkCount: 5, deletedCodeCount: 16 });
    });

    test("in an app that never called Auth.configure(), it reads nothing and answers not-configured, so the hourly job never fails there", async () =>
    {
        const wiring = await AuthTestWiring.create({ configuresAuth: false });

        expect(await (await prunerOf(wiring)).prune()).toEqual({ outcome: AuthPruneOutcome.NotConfigured });
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["reset_tokens", 0],
        ["magic_login_links", 1],
        [CODES_TABLE, 2],
    ])("a table that does not exist, %s, is answered tables-missing naming it, and nothing after it is pruned", async (tableName, statementsBeforeIt) =>
    {
        const wiring = await wiringWithAges();

        wiring.database.failNextStatementContaining(`"${tableName}"`, undefinedTableFailure(tableName));

        expect(await (await prunerOf(wiring)).prune()).toEqual({ outcome: AuthPruneOutcome.TablesMissing, missingTableName: tableName });
        expect(wiring.database.statements()).toHaveLength(statementsBeforeIt + 1);
    });

    test("any other failure of the database is thrown, never answered as a missing table", async () =>
    {
        const wiring = await wiringWithAges();
        const fault = new QueryExecutionError("canceling statement due to statement timeout", { sqlState: "57014", sql: "the statement", parameterCount: 0 });

        wiring.database.failNextStatementContaining(`"${CODES_TABLE}"`, fault);

        expect(await FailureCapture.rejection(async () => await (await prunerOf(wiring)).prune())).toBe(fault);
    });
});

describe("PruneAuthTokensJob — the hourly prune, as a worker runs it", () =>
{
    test("gets one attempt, since the next hour's run deletes what a failed one left", () =>
    {
        expect(PruneAuthTokensJob.maxAttempts).toBe(1);
    });

    test("may run for ten minutes, long enough for a large backlog", () =>
    {
        expect(PruneAuthTokensJob.timeout.toMilliseconds()).toBe(Duration.ofMinutes(10).toMilliseconds());
    });

    test("is named by a display name a minified build keeps", () =>
    {
        expect(PruneAuthTokensJob.displayName).toBe("PruneAuthTokensJob");
    });

    test("run by the key it is registered under, it prunes and finishes", async () =>
    {
        const wiring = await wiringWithAges();

        JobKernelHarness.requireOutcome(await runPruneJob(wiring), "finished");

        expect(wiring.database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(Array.from({ length: 6 }, () => "delete"));
    });

    test("a table that does not exist is logged as a warning naming it, telling the app to run the install, and the job does not fail", async () =>
    {
        const wiring = await wiringWithAges();

        wiring.database.failNextStatementContaining(`"${CODES_TABLE}"`, undefinedTableFailure(CODES_TABLE));

        JobKernelHarness.requireOutcome(await runPruneJob(wiring), "finished");

        const warnings = (await recordsCapturedOnChannel(wiring.log, "Auth")).filter((record) => record.levelName === "WARN");

        expect(warnings.map((record) => record.context)).toEqual([{ table: CODES_TABLE }]);
        expect(warnings[0]?.message).toContain("bun voltis auth:install-tables");
    });

    test("any other failure of the database fails the job", async () =>
    {
        const wiring = await wiringWithAges();
        const fault = new QueryExecutionError("canceling statement due to statement timeout", { sqlState: "57014", sql: "the statement", parameterCount: 0 });

        wiring.database.failNextStatementContaining('"reset_tokens"', fault);

        expect(JobKernelHarness.errorOf(await runPruneJob(wiring), QueryExecutionError)).toBe(fault);
    });
});
