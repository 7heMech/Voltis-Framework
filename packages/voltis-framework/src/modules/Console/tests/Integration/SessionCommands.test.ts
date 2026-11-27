import { afterEach, describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { SessionInstallTableCommand } from "@voltis/modules/Console/Commands/SessionInstallTableCommand";
import { SessionPruneCommand } from "@voltis/modules/Console/Commands/SessionPruneCommand";
import { SessionRevokeCommand } from "@voltis/modules/Console/Commands/SessionRevokeCommand";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { Application } from "@voltis/modules/System/Application";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { ScriptedConsoleIo } from "@voltis/modules/Testing/Internal/Console/ScriptedConsoleIo";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * The session's commands, run as the console runs them against a booted
 * app's `SessionManager`: `session:install-table`, `session:prune` and
 * `session:revoke`. Signing every user out is the most destructive thing
 * an operator can do to sessions, so `--everyone` asks first and fails
 * when it cannot ask; and everything a command echoes that came from
 * outside the process is sanitised before it reaches the terminal.
 */

const ADA = "0197a77e-1000-7000-8000-00000000ada1";

/** A command's run: how it ended, and what it wrote. */
type SessionCommandRun = {
    readonly outcome: CommandRunOutcome;
    readonly stdout: string;
    readonly stderr: string;
    readonly confirmQuestions: readonly string[];
};

/** What a command is run with: its parsed values, and the answers a prompt gets, or none for a console that cannot prompt. */
type SessionCommandInput = {
    readonly values?: Record<string, string | boolean>;
    readonly confirmAnswers?: readonly boolean[] | null;
};

const fakeDatabases: FakeDatabase[] = [];

/** An application stand-in whose container holds the wiring's manager, as a booted app's does. */
function applicationOver(wiring: SessionTestWiring): Application
{
    const container = createTestServiceContainer();

    container.registerFrameworkSingleton(SessionManager as unknown as ServiceConstructor<SessionManager>, wiring.manager, "SessionManager");

    return { container: container } as unknown as Application;
}

/** A console that cannot prompt, or one that answers from `confirmAnswers`. */
function consoleFor(captured: CapturedConsoleStreams, confirmAnswers: readonly boolean[] | null): ConsoleIo | ScriptedConsoleIo
{
    return confirmAnswers === null
        ? new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams)
        : new ScriptedConsoleIo(captured, confirmAnswers);
}

/** Runs `session:revoke` with `input` against `application`. */
async function runRevoke(application: Application | null, input: SessionCommandInput = {}): Promise<SessionCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const io = consoleFor(captured, input.confirmAnswers ?? null);
    const command = new SessionRevokeCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "session:revoke",
        signature: SessionRevokeCommand.signature,
        values: { everyone: false, force: false, ...input.values },
        application: application,
        io: io,
        handle: async (commandInput) => await command.handle(commandInput),
    });

    return {
        outcome: outcome,
        stdout: captured.stdout(),
        stderr: captured.stderr(),
        confirmQuestions: io instanceof ScriptedConsoleIo ? io.confirmQuestions : [],
    };
}

/** Runs `session:prune` against `application`. */
async function runPrune(application: Application | null): Promise<SessionCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new SessionPruneCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "session:prune",
        signature: SessionPruneCommand.signature,
        values: {},
        application: application,
        io: consoleFor(captured, null),
        handle: async () => await command.handle(),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr(), confirmQuestions: [] };
}

/** Runs `session:install-table`, with `--print` when asked, against `application`. */
async function runInstallTable(application: Application | null, print: boolean = false): Promise<SessionCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new SessionInstallTableCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "session:install-table",
        signature: SessionInstallTableCommand.signature,
        values: { print: print },
        application: application,
        io: consoleFor(captured, null),
        handle: async (commandInput) => await command.handle(commandInput),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr(), confirmQuestions: [] };
}

/** The failure a run ended with, which it must have. */
function failureOf(run: SessionCommandRun): { readonly exitCode: number; readonly message: string }
{
    if (run.outcome.outcome !== "failed")
    {
        throw new Error(`The command was expected to fail, but exited with ${run.outcome.exitCode}.`);
    }

    return { exitCode: run.outcome.failure.exitCode, message: run.outcome.failure.message };
}

/**
 * A wiring over a fake database whose sessions table reads back in the
 * `public` schema with `columnRows`, or as absent when there are none, for
 * the install command.
 */
function wiringOverFakeTable(columnRows: readonly { readonly name: string; readonly type: string }[], options: SessionTestWiringOptions = {}): {
    readonly wiring: SessionTestWiring;
    readonly fakeDatabase: FakeDatabase;
}
{
    const catalogue = new FakeSearchPathCatalogue(columnRows.length === 0
        ? []
        : [{ schemaName: "public", tableName: options.session?.table ?? "sessions", columns: columnRows }]);

    return wiringOverCatalogue(catalogue, options);
}

/** A wiring over a fake database whose catalogue is `catalogue`, as `wiringOverFakeTable()` builds one. */
function wiringOverCatalogue(catalogue: FakeSearchPathCatalogue, options: SessionTestWiringOptions = {}): {
    readonly wiring: SessionTestWiring;
    readonly fakeDatabase: FakeDatabase;
}
{
    ensureTestLoggerBootstrapped();

    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);
    fakeDatabase.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    return { wiring: SessionTestWiring.create({ ...options, databaseManager: fakeDatabase.manager }), fakeDatabase: fakeDatabase };
}

/** The columns an installed table reads back with, its user id as `userIdColumnType`. */
function installedColumns(userIdColumnType: string): readonly { readonly name: string; readonly type: string }[]
{
    return SessionSchemaSql.columnNames().map((columnName) => ({
        name: columnName,
        type: columnName === SessionSchemaSql.USER_ID_COLUMN ? userIdColumnType : "text",
    }));
}

/** The multi-statement SQL texts run on the fake's connections, as the install runs its DDL. */
function rawRunsOn(fakeDatabase: FakeDatabase): readonly string[]
{
    return fakeDatabase.connections.flatMap((connection) => connection.executedRawTexts);
}

/** Whether `text` holds a raw C0 control or DEL beyond the newlines the console writes. */
function holdsRawControl(text: string): boolean
{
    return [...text].some((character) =>
    {
        const codePoint = character.codePointAt(0) as number;

        return (codePoint < 0x20 && codePoint !== 0x0a) || codePoint === 0x7f;
    });
}

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }
});

describe("session:revoke — choosing who is signed out", () =>
{
    SessionTestWiring.installIsolation();

    test("neither --user nor --everyone, or both, exits 2, naming both, and revokes nothing", async () =>
    {
        const wiring = SessionTestWiring.create();

        await wiring.withSession({ userId: 42 });

        for (const values of [{}, { user: "42", everyone: true }])
        {
            const failure = failureOf(await runRevoke(applicationOver(wiring), { values: values }));

            expect([failure.exitCode, failure.message]).toEqual([
                Command.INVALID,
                "Pass --user=<id> to sign out one user on every device, or --everyone to sign out every user and guest.",
            ]);
        }

        expect(wiring.driver.storedRecords()).toHaveLength(1);
    });

    test("with no booted application it fails, naming what it needs", async () =>
    {
        const failure = failureOf(await runRevoke(null, { values: { user: "42" } }));

        expect(failure.message).toContain("needs a booted Voltis application");
    });
});

describe("session:revoke --user", () =>
{
    SessionTestWiring.installIsolation();

    test("signs one user out on every device, reading digits as a number, and reports how many", async () =>
    {
        const wiring = SessionTestWiring.create();
        const someoneElses = await wiring.withSession({ userId: 7 });

        await wiring.withSession({ userId: 42 });
        await wiring.withSession({ userId: 42 });

        const run = await runRevoke(applicationOver(wiring), { values: { user: "42" } });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("Revoked 2 session(s) of user '42'.");
        expect(wiring.driver.storedRecords().map((record) => record.id)).toEqual([someoneElses.record.id]);
    });

    test("a user with no sessions is reported as such, and the command still succeeds", async () =>
    {
        const run = await runRevoke(applicationOver(SessionTestWiring.create()), { values: { user: "42" } });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("User '42' had no sessions to revoke.");
    });

    test("an id a bigint column cannot hold exits 2, naming session.userIdType and the form it takes", async () =>
    {
        for (const userId of ["abc", "4.2", "-1", "99999999999999999999", ""])
        {
            const failure = failureOf(await runRevoke(applicationOver(SessionTestWiring.create()), { values: { user: userId } }));

            expect([userId, failure.exitCode]).toEqual([userId, Command.INVALID]);
            expect(failure.message).toContain("session.userIdType is 'bigint', which takes a whole number no larger than 9007199254740991.");
        }
    });

    test("with uuid user ids it signs the user out by a uuid in either case, and refuses digits as not a uuid", async () =>
    {
        const wiring = SessionTestWiring.create({ session: { userIdType: SessionUserIdType.Uuid } });

        await wiring.withSession({ userId: ADA });

        const revoked = await runRevoke(applicationOver(wiring), { values: { user: ADA.toUpperCase() } });
        const refused = failureOf(await runRevoke(applicationOver(wiring), { values: { user: "42" } }));

        expect(revoked.stdout).toContain("Revoked 1 session(s)");
        expect(wiring.driver.storedRecords()).toEqual([]);
        expect([refused.exitCode, refused.message.includes("session.userIdType is 'uuid', which takes a uuid.")]).toEqual([Command.INVALID, true]);
    });

    test("an id holding control bytes is echoed sanitised in its refusal, for either column type: no id holding one is ever valid, so a refusal is the one place it is echoed", async () =>
    {
        const hostileId = "4\x1b[31m2\x07";
        const bigintRefusal = failureOf(await runRevoke(applicationOver(SessionTestWiring.create()), { values: { user: hostileId } }));
        const uuidWiring = SessionTestWiring.create({ session: { userIdType: SessionUserIdType.Uuid } });
        const uuidRefusal = failureOf(await runRevoke(applicationOver(uuidWiring), { values: { user: `${ADA}\x1b]0;owned\x07` } }));

        expect([hostileId.length, hostileId.charCodeAt(1), hostileId.charCodeAt(7)]).toEqual([8, 0x1b, 0x07]);

        for (const refusal of [bigintRefusal, uuidRefusal])
        {
            expect(refusal.exitCode).toBe(Command.INVALID);
            expect(holdsRawControl(refusal.message)).toBe(false);
        }
    });
});

describe("session:revoke --everyone", () =>
{
    SessionTestWiring.installIsolation();

    /** A store holding two users' sessions and a guest's. */
    async function populatedWiring(): Promise<SessionTestWiring>
    {
        const wiring = SessionTestWiring.create();

        await wiring.withSession({ userId: 42 });
        await wiring.withSession({ userId: 7 });
        await wiring.withSession({ userId: null });

        return wiring;
    }

    test("with --force it signs every user and guest out without asking", async () =>
    {
        const wiring = await populatedWiring();
        const run = await runRevoke(applicationOver(wiring), { values: { everyone: true, force: true }, confirmAnswers: [] });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.confirmQuestions).toEqual([]);
        expect(run.stdout).toContain("Signed out every user and guest: revoked all 3 session(s) in the store.");
        expect(wiring.driver.storedRecords()).toEqual([]);
    });

    test("with no one to ask and no --force it fails, telling the operator to pass --force, and revokes nothing", async () =>
    {
        const wiring = await populatedWiring();
        const failure = failureOf(await runRevoke(applicationOver(wiring), { values: { everyone: true } }));

        expect(failure.message).toContain("Pass --force as well to do that without being asked.");
        expect(wiring.driver.storedRecords()).toHaveLength(3);
    });

    test("declined at the prompt, it revokes nothing and exits 1", async () =>
    {
        const wiring = await populatedWiring();
        const run = await runRevoke(applicationOver(wiring), { values: { everyone: true }, confirmAnswers: [false] });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: Command.FAILURE });
        expect(run.stdout).toContain("No session was revoked.");
        expect(wiring.driver.storedRecords()).toHaveLength(3);
    });

    test("confirmed at the prompt, it signs everyone out, and the question it asked says so in plain terms", async () =>
    {
        const wiring = await populatedWiring();
        const run = await runRevoke(applicationOver(wiring), { values: { everyone: true }, confirmAnswers: [true] });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.confirmQuestions).toEqual(["Delete EVERY session in the store? Every user and every guest will be signed out, on every device."]);
        expect(wiring.driver.storedRecords()).toEqual([]);
    });
});

describe("session:prune", () =>
{
    SessionTestWiring.installIsolation();

    test("deletes the expired sessions and reports how many, keeping the live one", async () =>
    {
        const wiring = SessionTestWiring.create();
        const live = await wiring.withSession({ userId: 42 });

        await wiring.withSession({ expiresAt: Clock.now() });
        await wiring.withSession({ expiresAt: Clock.now() });

        const run = await runPrune(applicationOver(wiring));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("Deleted 2 expired session(s).");
        expect(wiring.driver.storedRecords().map((record) => record.id)).toEqual([live.record.id]);
    });

    test("with nothing expired it says so, and works with sessions turned off", async () =>
    {
        const run = await runPrune(applicationOver(SessionTestWiring.create({ session: { enabled: false } })));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("There were no expired sessions to delete.");
    });
});

describe("session:install-table", () =>
{
    SessionTestWiring.installIsolation();

    test("--print shows the table's SQL, line by line, and runs nothing", async () =>
    {
        const { wiring, fakeDatabase } = wiringOverFakeTable([]);
        const run = await runInstallTable(applicationOver(wiring), true);

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout.trimEnd()).toBe(SessionSchemaSql.render("sessions", SessionUserIdType.Bigint).trimEnd());
        expect(fakeDatabase.statements()).toEqual([]);
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("a table that is not there is created, and the command says so", async () =>
    {
        const { wiring, fakeDatabase } = wiringOverFakeTable([]);
        const run = await runInstallTable(applicationOver(wiring));

        expect(run.stdout).toContain("Created the session table 'public.sessions'.");
        expect(rawRunsOn(fakeDatabase)).toEqual([SessionSchemaSql.render("sessions", SessionUserIdType.Bigint)]);
    });

    test("a table already installed is reported as installed, and running again is safe", async () =>
    {
        const { wiring } = wiringOverFakeTable(installedColumns("bigint"));
        const run = await runInstallTable(applicationOver(wiring));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("The session table 'public.sessions' is already installed.");
    });

    test("a table whose user_id type differs from session.userIdType is refused with SessionTableMismatchError, and nothing is run on it", async () =>
    {
        const { wiring, fakeDatabase } = wiringOverFakeTable(installedColumns("uuid"));
        const refusal = await FailureCapture.rejection(async () => await runInstallTable(applicationOver(wiring)), SessionTableMismatchError);

        expect(refusal.message).toContain("session.userIdType");
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("a table installed in a schema the search path reaches later is kept: reported in its own schema, with nothing run", async () =>
    {
        const catalogue = new FakeSearchPathCatalogue([{ schemaName: "public", tableName: "sessions", columns: installedColumns("bigint") }], ["app", "public"]);
        const { wiring, fakeDatabase } = wiringOverCatalogue(catalogue);
        const run = await runInstallTable(applicationOver(wiring));

        expect(run.stdout).toContain("The session table 'public.sessions' is already installed.");
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("it runs with sessions turned off, on the table the settings name", async () =>
    {
        const { wiring } = wiringOverFakeTable([], { session: { enabled: false, table: "user_sessions" } });
        const run = await runInstallTable(applicationOver(wiring));

        expect(run.stdout).toContain("Created the session table 'public.user_sessions'.");
    });
});
