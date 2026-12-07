import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import { AuthPruneCommand } from "@voltis/modules/Console/Commands/AuthPruneCommand";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { ProcessStreamCapture } from "@voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The prune of auth's expired links and codes on real Postgres, judged
 * by the database's clock. A link or a code that has stopped working
 * already does nothing, so the prune frees space and, above all,
 * removes a new address that someone asked for and nobody confirmed,
 * which must not be kept past `auth.emailChange.pendingExpiry`. The
 * default suite pins the statements; only Postgres shows which rows
 * they reach.
 *
 * Each rule is pinned at its boundary by the rows' own times, with a
 * row a minute past it and a row a minute short of it: a link and a
 * verification code at their expiry, a code whose send failed at a
 * code's life, a change of address at the pending expiry whatever its
 * code's expiry, and what a cancelled change left at the gap between
 * codes. The prune is run as `auth:prune` in a process of its own, in
 * this process with the app's clock an hour ahead, which must change
 * nothing, and by a real queue worker as the hourly job it queues for
 * the run it missed. Rows the app's own calls made are pruned at the
 * expiry the database gave them.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_prune" });

/** The key the framework's prune of auth's links and codes is registered under, which its rows carry. */
const PRUNE_JOB_KEY: string = "voltis#PruneAuthTokensJob";

/** What a worker logs when it queues a scheduled run that came due while no worker had queued it. */
const CAUGHT_UP_LOG_FRAGMENT: string = "so it is queued now";

/** How far either side of a boundary each row is put, which is longer than any case takes to run its prune. */
const MARGIN_MS: number = Duration.ofMinutes(1).toMilliseconds();

/** How long a run of `auth:prune` may take to exit: a boot from source and the prune. */
const COMMAND_EXIT_TIMEOUT_MS: number = 30_000;

/** How long a worker may take to report it is taking jobs, which `SubprocessApp` bounds. */
const WORKER_READY_WAIT_MS: number = 30_000;

/** How long `waitForExit()` waits for the worker. */
const WORKER_EXIT_WAIT_MS: number = 20_000;

/** Room for the app's boot in this process and the case's own reads, beside the waits each case's timeout adds up. */
const BOOT_AND_READS_MS: number = 15_000;

// The settings the prune reads, at the defaults the live fixture leaves them at.
const RESET_LINK_EXPIRY_MS: number = AuthSettings.DEFAULT_RESET_LINK_EXPIRY_MS;
const MAGIC_LINK_EXPIRY_MS: number = AuthSettings.DEFAULT_MAGIC_LINK_EXPIRY_MS;
const CODE_EXPIRY_MS: number = AuthSettings.DEFAULT_VERIFICATION_CODE_EXPIRY_MS;
const PENDING_EXPIRY_MS: number = AuthSettings.DEFAULT_EMAIL_CHANGE_PENDING_EXPIRY_MS;
const RESEND_AFTER_MS: number = AuthSettings.DEFAULT_RESEND_AFTER_MS;

/** One of the prune's rules: which rows it reaches, and how long after a row is made the row reaches it. */
type PruneBoundary = {
    /** What the rule's rows are, which starts the address of each row's owner. */
    readonly name: string;
    readonly table: AuthLiveTable;

    /** The purpose of a row of the codes table, or `null` for a link. */
    readonly purpose: VerificationCodePurpose | null;

    /** How long after it is made a row reaches the boundary. */
    readonly lifeMs: number;

    /** How long after it is made a row's own expiry falls, or `null` for a row with none. */
    readonly expiresAfterMs: number | null;

    readonly hasFailedToSend: boolean;
};

/** One row put on one side of a boundary, owned by a user whose address names it. */
type BoundaryRow = {
    readonly boundary: PruneBoundary;

    /** The owning user's address, which names the row. */
    readonly label: string;

    /** How long before the database's now the row was made. */
    readonly ageMs: number;

    readonly isPastItsBoundary: boolean;
};

/** Each of the prune's rules. */
const PRUNE_BOUNDARIES: readonly PruneBoundary[] = [
    // A link goes once its own expiry has passed.
    {
        name: "reset-link",
        table: AuthLiveTable.ResetTokens,
        purpose: null,
        lifeMs: RESET_LINK_EXPIRY_MS,
        expiresAfterMs: RESET_LINK_EXPIRY_MS,
        hasFailedToSend: false,
    },
    {
        name: "magic-link",
        table: AuthLiveTable.MagicLinks,
        purpose: null,
        lifeMs: MAGIC_LINK_EXPIRY_MS,
        expiresAfterMs: MAGIC_LINK_EXPIRY_MS,
        hasFailedToSend: false,
    },
    // A verification code goes once its own expiry has passed.
    {
        name: "code",
        table: AuthLiveTable.VerificationCodes,
        purpose: VerificationCodePurpose.VerifyCurrentAddress,
        lifeMs: CODE_EXPIRY_MS,
        expiresAfterMs: CODE_EXPIRY_MS,
        hasFailedToSend: false,
    },
    // A code whose send failed has no expiry, and goes once a code's life
    // has passed since it was asked for.
    {
        name: "unsent-code",
        table: AuthLiveTable.VerificationCodes,
        purpose: VerificationCodePurpose.VerifyCurrentAddress,
        lifeMs: CODE_EXPIRY_MS,
        expiresAfterMs: null,
        hasFailedToSend: true,
    },
    // A change of address goes at the pending expiry, judged by its age and
    // never by its code's expiry, which has passed for both its rows.
    {
        name: "address-change",
        table: AuthLiveTable.VerificationCodes,
        purpose: VerificationCodePurpose.ProveNewAddress,
        lifeMs: PENDING_EXPIRY_MS,
        expiresAfterMs: CODE_EXPIRY_MS,
        hasFailedToSend: false,
    },
    // What a cancelled change left holds the gap between codes, and goes
    // once the gap has passed.
    {
        name: "cancelled-change",
        table: AuthLiveTable.VerificationCodes,
        purpose: VerificationCodePurpose.CancelledAddressChange,
        lifeMs: RESEND_AFTER_MS,
        expiresAfterMs: null,
        hasFailedToSend: false,
    },
];

/** Each rule's two rows: one a minute past its boundary, which the prune deletes, and one a minute short of it, which it keeps. */
const BOUNDARY_ROWS: readonly BoundaryRow[] = PRUNE_BOUNDARIES.flatMap((boundary) => [
    { boundary: boundary, label: `${boundary.name}-past@example.test`, ageMs: boundary.lifeMs + MARGIN_MS, isPastItsBoundary: true },
    { boundary: boundary, label: `${boundary.name}-short@example.test`, ageMs: boundary.lifeMs - MARGIN_MS, isPastItsBoundary: false },
]);

/** The rows the prune must keep, by label. */
const ROWS_SHORT_OF_THEIR_BOUNDARY: readonly string[] = BOUNDARY_ROWS
    .filter((row) => row.isPastItsBoundary === false)
    .map((row) => row.label)
    .sort();

/** What `auth:prune` reports once it has deleted every row past its boundary: both kinds of link, and the four rows of the codes table. */
const BOUNDARY_PRUNE_REPORT: string = "Deleted 2 expired link(s), and 4 expired code(s) and unconfirmed change(s) of address.";

/** An interval Postgres reads, of `milliseconds`. */
function intervalOf(milliseconds: number): string
{
    return `${milliseconds} milliseconds`;
}

/**
 * Puts every row of {@link BOUNDARY_ROWS} in auth's tables, each owned
 * by a user of its own, with its times counted from the database's now.
 * A row with no expiry, or that never failed to send, binds `null` for
 * that time, which `now()` plus or minus keeps as `null`.
 */
async function seedRowsEitherSideOfEachBoundary(): Promise<void>
{
    for (const row of BOUNDARY_ROWS)
    {
        const { boundary } = row;
        const owner = await harness.adminExecute(
            `insert into ${harness.qualifiedName(AuthLiveTable.Users)} (email, first_name) values ($1, 'Owner') returning id::text as id`,
            [row.label]
        );
        const ownerId = String(owner.rows[0]?.["id"]);
        const age = intervalOf(row.ageMs);
        const expiresIn = boundary.expiresAfterMs === null ? null : intervalOf(boundary.expiresAfterMs - row.ageMs);

        if (boundary.purpose === null)
        {
            await harness.adminExecute(
                `insert into ${harness.qualifiedName(boundary.table)} (id, user_id, email, token_hash, expires_at, created_at) `
                + "values (gen_random_uuid(), $1, $2, gen_random_uuid()::text, now() + $3::interval, now() - $4::interval)",
                [ownerId, row.label, expiresIn, age]
            );

            continue;
        }

        // A cancelled change's mark keeps no address and no hash, and a
        // code whose send failed keeps no hash, as the code store leaves them.
        const keepsAddress = boundary.purpose !== VerificationCodePurpose.CancelledAddressChange;
        const keepsHash = keepsAddress && boundary.hasFailedToSend === false;

        await harness.adminExecute(
            `insert into ${harness.qualifiedName(boundary.table)} (id, user_id, purpose, email, code_hash, expires_at, send_failed_at, created_at) `
            + "values (gen_random_uuid(), $1, $2, $3, $4, now() + $5::interval, now() - $6::interval, now() - $7::interval)",
            [
                ownerId,
                boundary.purpose,
                keepsAddress ? row.label : null,
                keepsHash ? "a hash" : null,
                expiresIn,
                boundary.hasFailedToSend ? age : null,
                age,
            ]
        );
    }
}

/**
 * How many rows the finished jobs table holds, the framework's own jobs
 * among them: in the prune's case, the prune is the one job a worker runs.
 */
async function finishedJobCount(): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as row_count from ${QueueLiveApp.wholeTableOf(harness, "finished_jobs")}`
    );

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

/** The label of every row left in auth's tables of links and codes, sorted. */
async function remainingRowLabels(): Promise<readonly string[]>
{
    const labels: string[] = [];

    for (const table of [AuthLiveTable.ResetTokens, AuthLiveTable.MagicLinks, AuthLiveTable.VerificationCodes])
    {
        const result = await harness.adminExecute(
            `select owner.email::text as label from ${harness.qualifiedName(table)} as row_left `
            + `join ${harness.qualifiedName(AuthLiveTable.Users)} as owner on owner.id = row_left.user_id`
        );

        labels.push(...result.rows.map((row) => String(row["label"])));
    }

    return labels.sort();
}

/** The database's now, as an instant. */
async function databaseNow(): Promise<Instant>
{
    const result = await harness.adminExecute("select (extract(epoch from now()) * 1000)::float8 as now_ms");

    return Instant.fromEpochMilliseconds(Math.trunc(Number(result.rows[0]?.["now_ms"])));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("the prune of expired links and codes, by the database's clock", () =>
{
    // Registered first, so a process still running from a composed root
    // is killed before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    liveTest("auth:prune, run as a process, deletes every row past its boundary, keeps every row a minute short of it, and says how many of each kind it deleted", async () =>
    {
        const { app } = await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-prune-command", mailer: null });

        await seedRowsEitherSideOfEachBoundary();

        const pruneRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["auth:prune"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        pruneRun.expectExitCode(0);
        expect(pruneRun.standardOutput).toContain(BOUNDARY_PRUNE_REPORT);
        expect(await remainingRowLabels()).toEqual(ROWS_SHORT_OF_THEIR_BOUNDARY);
    }, COMMAND_EXIT_TIMEOUT_MS + BOOT_AND_READS_MS);

    liveTest("with the app's clock an hour ahead of the database's, the prune deletes the same rows and keeps the same rows, since every boundary is judged by the database's clock", async () =>
    {
        const { application } = await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-prune-clock", mailer: null });

        await seedRowsEitherSideOfEachBoundary();
        // An hour ahead, every row short of its boundary would be past it
        // by the app's clock.
        Clock.bind(new FrozenClock((await databaseNow()).plus(Duration.ofHours(1))));

        const pruned = await ProcessStreamCapture.during(async () => await application.callCommand(AuthPruneCommand));

        expect(pruned.result.exitCode).toBe(0);
        expect(pruned.stdout).toContain(BOUNDARY_PRUNE_REPORT);
        expect(await remainingRowLabels()).toEqual(ROWS_SHORT_OF_THEIR_BOUNDARY);
    });

    liveTest("a reset link and a verification code the app made go once the expiry the database gave each when it was made has passed, and stay a minute before it", async () =>
    {
        const { application } = await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-prune-made", mailer: null });
        const store = new AuthLiveStore(harness);
        const pastId = await AuthLiveApp.createUser({ email: "past@example.test", password: "correct horse battery" });
        const shortId = await AuthLiveApp.createUser({ email: "short@example.test", password: "correct horse battery" });

        for (const emailAddress of ["past@example.test", "short@example.test"])
        {
            await Passwords.sendResetLink(emailAddress);
            await EmailVerification.send(await AuthLiveApp.userWithAddress(emailAddress));
        }

        // Moving a row's times back as far as its life, give or take a
        // minute, leaves it a minute past its expiry, or a minute short.
        const timeColumns = ["created_at", "expires_at"];

        await store.ageRowsOf(AuthLiveTable.ResetTokens, pastId, timeColumns, Duration.ofMilliseconds(RESET_LINK_EXPIRY_MS + MARGIN_MS));
        await store.ageRowsOf(AuthLiveTable.ResetTokens, shortId, timeColumns, Duration.ofMilliseconds(RESET_LINK_EXPIRY_MS - MARGIN_MS));
        await store.ageRowsOf(AuthLiveTable.VerificationCodes, pastId, timeColumns, Duration.ofMilliseconds(CODE_EXPIRY_MS + MARGIN_MS));
        await store.ageRowsOf(AuthLiveTable.VerificationCodes, shortId, timeColumns, Duration.ofMilliseconds(CODE_EXPIRY_MS - MARGIN_MS));

        const pruned = await ProcessStreamCapture.during(async () => await application.callCommand(AuthPruneCommand));

        expect(pruned.stdout).toContain("Deleted 1 expired link(s), and 1 expired code(s) and unconfirmed change(s) of address.");
        expect(await remainingRowLabels()).toEqual(["short@example.test", "short@example.test"]);
    });

    liveTest("the hourly prune, scheduled on the database queue connection auth.prune.queueConnection names, is queued by a starting worker for the run it missed, and that worker deletes every row past its boundary and keeps the rest", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const { app, application } = await AuthLiveApp.boot(harness, {
            applicationName: "voltis-live-auth-prune-worker",
            mailer: null,
            extraOverrides: {
                "config/auth.ts": { copyFrom: LiveApp.overridePath("modules/InstallProbe/auth-hourly-prune.ts", AuthLiveApp.OVERRIDES_BASE) },
            },
        });
        const pruneEntries = (await application.container.resolve(QueueManager))
            .scheduleEntriesFor("database")
            .filter((entry) => entry.work.classKey === PRUNE_JOB_KEY);

        expect(pruneEntries.map((entry) => [entry.occurrences.expression, entry.occurrences.timeZone, entry.work.options.queue]))
            .toEqual([["0 * * * *", "UTC", QueueValueDomain.INTERNAL_QUEUE_NAME]]);

        await seedRowsEitherSideOfEachBoundary();
        // The last run any worker queued was two hours before the hour just
        // gone, so a starting worker finds that hour's run missed.
        await harness.adminExecute(
            `insert into ${harness.qualifiedName("job_schedules")} (task, job, last_run_due_at) values ($1, $2, date_trunc('hour', now()) - interval '2 hours')`,
            [pruneEntries[0]?.taskKey ?? null, PRUNE_JOB_KEY]
        );

        const worker = await QueueLiveApp.startWorker(app.composedRoot);

        expect(await QueueLiveApp.stopWorkerOnce(
            worker,
            async () => await finishedJobCount() === 1,
            "the worker has run the prune",
            WORKER_EXIT_WAIT_MS
        )).toEqual({ exitCode: 0, signalCode: null });
        expect(QueueLiveApp.logLinesOf(worker)
            .filter((line) => line.message.includes(CAUGHT_UP_LOG_FRAGMENT))
            .map((line) => line.context["job"])).toEqual(["PruneAuthTokensJob"]);
        expect(await remainingRowLabels()).toEqual(ROWS_SHORT_OF_THEIR_BOUNDARY);

        const finishedJobs = await harness.adminExecute(`select kind, queue, job, attempts from ${QueueLiveApp.wholeTableOf(harness, "finished_jobs")}`);

        expect(finishedJobs.rows).toEqual([{ kind: "framework", queue: QueueValueDomain.INTERNAL_QUEUE_NAME, job: PRUNE_JOB_KEY, attempts: 1 }]);
    }, QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + WORKER_READY_WAIT_MS + WORKER_EXIT_WAIT_MS + BOOT_AND_READS_MS);
});
