import { describe, expect, test } from "bun:test";
import { Command } from "#voltis/modules/Console/Command";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { LoggerConfigurator } from "#voltis/modules/Logging/Config/LoggerConfigurator";
import type { LoggingConfigShape, LoggingProcessorsConfig } from "#voltis/modules/Logging/Config/LoggingConfig";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { RequestLoggingMiddleware } from "#voltis/modules/Logging/Middleware/RequestLoggingMiddleware";
import { queue } from "#voltis/modules/Queue/Helpers/queue";
import { SignInCasesLogRecordJob } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/SignInCases/Application/Jobs/SignInCasesLogRecordJob";
import { AuthModuleQueue } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { ScriptedConsoleIo } from "#voltis/modules/Testing/Internal/Console/ScriptedConsoleIo";

/**
 * The ids of the user a request acts as, on the records logged while it
 * runs, with the logger's processors built from the logging config as
 * a booted app builds them. A record that named the wrong user, or none,
 * would mislead whoever reads the log about who did what, so this file
 * pins which records carry `userId` and `impersonatorId` and which carry
 * neither: a signed-in request's own records, the request log's and an
 * error's, a record after each change of user within one request, a
 * stream producer's, and none for a guest, a record made before the
 * loader runs, a job's, or a console command's. It also pins that the
 * `processors.userId` setting turns the ids off, that they are written
 * with `processors.requestId` off, and that a request given an id has it
 * on its records only while `processors.requestId` is on.
 */

const PASSWORD = "correct horse battery staple";

const ADA_ID = 1;
const GRACE_ID = 2;

/** The message of every record a case logs itself, found again by the marker in its context. */
const MARKED_RECORD = "A record the case logged.";

/** The message the before-the-loader middleware logs. */
const BEFORE_LOADER_RECORD = "A record logged before the loader ran.";

/** The message the command logs. */
const COMMAND_RECORD = "A record a console command logged.";

/** A global middleware, run before a route's own, so before the loader, that logs one record. */
class LogBeforeLoaderMiddleware extends Middleware
{
    public static readonly displayName: string = "LogBeforeLoaderMiddleware";

    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        log().channel("SignInCases").info(BEFORE_LOADER_RECORD);

        return next();
    }
}

/** A console command that logs one record and does nothing else. */
class LogRecordCommand extends Command
{
    public static override readonly displayName: string = "LogRecordCommand";

    public static readonly signature = defineSignature("sign-in-cases:log");

    public static readonly description = "Logs one record.";

    public async handle(): Promise<number>
    {
        log().channel("SignInCases").info(COMMAND_RECORD);

        return 0;
    }
}

/** Logs one record carrying the marker the query names. */
function logMarkedRecord(context: RouteContext): HttpResponse
{
    log().channel("SignInCases").info(MARKED_RECORD, { marker: context.request.query.get("marker") });

    return context.response.noContent();
}

function failWithAnError(_context: RouteContext): HttpResponse
{
    throw new Error("The case's route failed on purpose.");
}

/** Signs the signed-in user in as Grace, in the read-only mode the settings give. */
async function impersonateGrace(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: GRACE_ID }));

    return context.response.noContent();
}

/** Logs a record before and after each change of the request's user, within one request. */
async function logThroughChangesOfUser(context: RouteContext): Promise<HttpResponse>
{
    const logStep = (step: string): void =>
    {
        log().channel("SignInCases").info(MARKED_RECORD, { marker: step });
    };

    logStep("before");
    await context.auth.authenticate({ email: "ada@example.test", password: PASSWORD } as never);
    logStep("signed-in");
    await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: GRACE_ID }), { readOnly: false });
    logStep("impersonating");
    await context.auth.stopImpersonating();
    logStep("stopped");
    await context.auth.invalidateSession();
    logStep("signed-out");

    return context.response.noContent();
}

/** Logs a record, queues the job that logs one, and logs another once the job has run on the sync queue. */
async function logAroundQueuedJob(context: RouteContext): Promise<HttpResponse>
{
    log().channel("SignInCases").info(MARKED_RECORD, { marker: "before-the-job" });
    await queue().push(SignInCasesLogRecordJob, { marker: "the-job" });
    log().channel("SignInCases").info(MARKED_RECORD, { marker: "after-the-job" });

    return context.response.noContent();
}

/** Answers with a stream whose producer logs a record, after the route's handler has returned. */
function logFromStreamProducer(context: RouteContext): HttpResponse
{
    return context.response.stream(async function logThenWrite(stream): Promise<void>
    {
        log().channel("SignInCases").info(MARKED_RECORD, { marker: "in-the-producer" });
        await stream.write("written");
    });
}

/**
 * A wiring whose users table holds Ada and Grace, any user may sign in as
 * another, the real Queue module runs jobs on its sync connection, and
 * the logger's processors are built from a logging config whose
 * `processors` are `processors`, every record reaching the wiring's
 * capturing transport. Each request is given an id, as the server gives
 * one, only when `givesRequestIds` is set.
 */
async function wiringLoggingAsConfigured(processors: LoggingProcessorsConfig = {}, options: { readonly givesRequestIds?: boolean } = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create({
        queueModule: AuthModuleQueue.Module,
        allowImpersonationWhen: () => true,
        ...(options.givesRequestIds === undefined ? {} : { givesRequestIds: options.givesRequestIds }),
    });
    const passwordHash = await wiring.hashes.make(PASSWORD);
    const loggingConfig: LoggingConfigShape = {
        level: "debug",
        default: "app",
        channels: [{ name: "app" }],
        transports: [{ driver: "null" }],
        processors: { env: false, ...processors },
    };

    new LoggerConfigurator({ applicationBasePath: "/app" }).apply(getGlobalLogger(), loggingConfig);
    getGlobalLogger().setTransports([wiring.log]);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: ADA_ID, email: "ada@example.test", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: GRACE_ID, email: "grace@example.test", firstName: "Grace", passwordHash: passwordHash }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("GET", "/log", logMarkedRecord);
    wiring.webRoute("GET", "/fail", failWithAnError);
    wiring.webRoute("POST", "/impersonate-grace", impersonateGrace);
    wiring.webRoute("POST", "/log-through-changes", logThroughChangesOfUser);
    wiring.webRoute("GET", "/log-around-job", logAroundQueuedJob);
    wiring.webRoute("GET", "/log-from-stream", logFromStreamProducer);
    wiring.harness.plainRoute("GET", "/outside-the-web-group", logMarkedRecord);

    return wiring;
}

/** Every record logged so far, once the logger has flushed. */
async function recordsLogged(wiring: AuthTestWiring): Promise<readonly LogRecord[]>
{
    await log().flush();

    return wiring.log.records();
}

/** The one record the case logged with `marker`. Fails loud when there is none, or more than one. */
async function markedRecord(wiring: AuthTestWiring, marker: string): Promise<LogRecord>
{
    const found = (await recordsLogged(wiring)).filter((record) => record.message === MARKED_RECORD && record.context["marker"] === marker);

    if (found.length !== 1)
    {
        throw new Error(`Expected one record marked ${marker}, and found ${String(found.length)}.`);
    }

    return found[0] as LogRecord;
}

/** The ids a record carries, `null` for each it does not. */
function idsOn(record: LogRecord): readonly [unknown, unknown]
{
    return [record.extra["userId"] ?? null, record.extra["impersonatorId"] ?? null];
}

AuthTestWiring.installIsolation();

describe("the user's ids on the records of a signed-in request", () =>
{
    test("a record logged while a signed-in request runs carries the user's id, and no impersonator's", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("GET", "/log?marker=signed-in");

        expect(idsOn(await markedRecord(wiring, "signed-in"))).toEqual([ADA_ID, null]);
    });

    test("only the ids are added: no record carries the user's address or any other column", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("GET", "/log?marker=signed-in");

        const record = await markedRecord(wiring, "signed-in");

        expect(Object.keys(record.extra).toSorted()).toEqual(["userId"]);
        expect(JSON.stringify([record.message, record.context, record.extra])).not.toContain("ada@example.test");
    });

    test("the request log's record carries the user's id", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();

        wiring.harness.middlewareGlobalRegistry.registerBeforeMiddleware(new RequestLoggingMiddleware());

        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("GET", "/log?marker=signed-in");

        const requestLogRecord = (await recordsLogged(wiring)).find((record) => record.channel === "HTTP" && record.message.startsWith("GET /log"));

        expect(requestLogRecord === undefined ? null : idsOn(requestLogRecord)).toEqual([ADA_ID, null]);
    });

    test("the record of an error a signed-in request threw carries the user's id", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const failed = await client.send("GET", "/fail");
        const errorRecord = (await recordsLogged(wiring)).find((record) => record.message.startsWith("Unhandled exception on GET /fail"));

        expect(failed.response.status).toBe(500);
        expect(errorRecord === undefined ? null : idsOn(errorRecord)).toEqual([ADA_ID, null]);
    });

    test("a record logged by a stream's producer, after the route's handler has returned, carries its request's user id", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const streamed = await client.send("GET", "/log-from-stream");

        expect(await streamed.response.text()).toBe("written");
        expect(idsOn(await markedRecord(wiring, "in-the-producer"))).toEqual([ADA_ID, null]);
    });
});

describe("the ids while signed in as another user", () =>
{
    test("a record carries the id of the user acted as and the impersonator's beside it, and so does the request log's", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();

        wiring.harness.middlewareGlobalRegistry.registerBeforeMiddleware(new RequestLoggingMiddleware());

        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("POST", "/impersonate-grace");
        await client.send("GET", "/log?marker=acting");

        const requestLogRecord = (await recordsLogged(wiring)).find((record) => record.channel === "HTTP" && record.message.startsWith("GET /log"));

        expect(idsOn(await markedRecord(wiring, "acting"))).toEqual([GRACE_ID, ADA_ID]);
        expect(requestLogRecord === undefined ? null : idsOn(requestLogRecord)).toEqual([GRACE_ID, ADA_ID]);
    });

    test("within one request, a record after each change of user carries the ids as they then are", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();

        await wiring.client().send("POST", "/log-through-changes");

        const idsByStep = await Promise.all(["before", "signed-in", "impersonating", "stopped", "signed-out"].map(async (step) => idsOn(await markedRecord(wiring, step))));

        expect(idsByStep).toEqual([
            [null, null],
            [ADA_ID, null],
            [GRACE_ID, ADA_ID],
            [ADA_ID, null],
            [null, null],
        ]);
    });
});

describe("the records that carry no user id", () =>
{
    test("a guest's records carry neither id, on a route outside the web group and on one inside it", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const guest = wiring.client();

        await guest.send("GET", "/outside-the-web-group?marker=outside");
        await guest.send("GET", "/log?marker=inside");

        expect([idsOn(await markedRecord(wiring, "outside")), idsOn(await markedRecord(wiring, "inside"))]).toEqual([[null, null], [null, null]]);
    });

    test("a record logged before the loader runs carries neither id, though the request's session is signed in", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();

        wiring.harness.middlewareGlobalRegistry.registerBeforeMiddleware(new LogBeforeLoaderMiddleware());

        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        wiring.log.clear();
        await client.send("GET", "/log?marker=after-the-loader");

        const beforeTheLoader = (await recordsLogged(wiring)).filter((record) => record.message === BEFORE_LOADER_RECORD);

        expect(beforeTheLoader.map(idsOn)).toEqual([[null, null]]);
        expect(idsOn(await markedRecord(wiring, "after-the-loader"))).toEqual([ADA_ID, null]);
    });

    test("a job's records carry neither id, though a signed-in request queued it and the sync queue ran it inside that request", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const queued = await client.send("GET", "/log-around-job");
        const jobRecords = (await recordsLogged(wiring)).filter((record) => record.message === SignInCasesLogRecordJob.RECORD_MESSAGE);

        expect(queued.response.status).toBe(204);
        expect(jobRecords.map(idsOn)).toEqual([[null, null]]);
    });

    test("the request that queued the job still carries the user's id after the job has run", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("GET", "/log-around-job");

        expect([idsOn(await markedRecord(wiring, "before-the-job")), idsOn(await markedRecord(wiring, "after-the-job"))]).toEqual([[ADA_ID, null], [ADA_ID, null]]);
    });

    test("a console command's records carry neither id, though a signed-in request ran just before it in the same process", async () =>
    {
        const wiring = await wiringLoggingAsConfigured();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const command = new LogRecordCommand();

        await client.send("GET", "/log?marker=signed-in");
        await CommandTestRunner.run({
            command: command,
            commandName: "sign-in-cases:log",
            signature: LogRecordCommand.signature,
            values: {},
            application: null,
            io: new ScriptedConsoleIo(CapturedConsoleStreams.create(), []),
            handle: async () => await command.handle(),
        });

        const commandRecords = (await recordsLogged(wiring)).filter((record) => record.message === COMMAND_RECORD);

        expect(commandRecords.map(idsOn)).toEqual([[null, null]]);
    });
});

describe("the logging config's processor settings", () =>
{
    test.each([
        { label: "with processors.requestId turned off", processors: { requestId: false }, carriesUserId: true },
        { label: "with processors.userId turned off", processors: { userId: false }, carriesUserId: false },
        { label: "with processors.userId left out", processors: {}, carriesUserId: true },
    ])("$label, a signed-in request's record carries the user's id only while the setting leaves it on", async ({ processors, carriesUserId }) =>
    {
        const wiring = await wiringLoggingAsConfigured(processors);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("GET", "/log?marker=signed-in");

        expect(idsOn(await markedRecord(wiring, "signed-in"))).toEqual([carriesUserId ? ADA_ID : null, null]);
    });

    test.each([
        { label: "with processors.requestId left out", processors: {}, carriesRequestId: true, carriesUserId: true },
        { label: "with processors.requestId turned on", processors: { requestId: true }, carriesRequestId: true, carriesUserId: true },
        { label: "with processors.requestId turned off", processors: { requestId: false }, carriesRequestId: false, carriesUserId: true },
        { label: "with processors.userId turned off", processors: { userId: false }, carriesRequestId: true, carriesUserId: false },
    ])("$label, a signed-in request given an id has that id on its record only while the setting leaves it on, and the user's id by its own setting", async ({ processors, carriesRequestId, carriesUserId }) =>
    {
        const wiring = await wiringLoggingAsConfigured(processors, { givesRequestIds: true });
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const logged = await client.send("GET", "/log?marker=signed-in");
        const record = await markedRecord(wiring, "signed-in");

        expect(logged.context.requestId).not.toBeNull();
        expect(logged.response.headers.get("X-Request-Id")).toBe(logged.context.requestId);
        expect([record.extra["requestId"] ?? null, record.extra["userId"] ?? null]).toEqual([
            carriesRequestId ? logged.context.requestId : null,
            carriesUserId ? ADA_ID : null,
        ]);
    });
});
