import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Auth } from "@voltis/modules/Auth/Auth";
import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LeftRunningWork } from "@voltis/modules/Testing/Internal/Async/LeftRunningWork";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * `Auth.*` called from each place an application runs code: a request,
 * a console command, a job's attempt, out-of-band work, code in no scope
 * at all, and work that outlived its request. The manager is one object
 * for the process and holds no user, so it works the same from each;
 * what differs is what each scope lets the module see. A
 * `beginTransaction()` handle is tracked per scope, so a write beside
 * one is refused wherever a scope can see it, and cannot be refused
 * where no scope is open, which this file pins as the limit it is.
 *
 * Each call creates a user: the one call that writes and dispatches an
 * event, so both what it did and what it reported can be read.
 */

const AUTH_APP_PATH: string = fileURLToPath(new URL("../fixtures/auth-app", import.meta.url));

let authAppTree: ScannedFixtureTree;

AuthTestWiring.installIsolation();

beforeAll(async () =>
{
    authAppTree = await ScannedFixtureTree.scan(AUTH_APP_PATH);
});

/** Creates Grace through the `Auth` facade, from wherever the call is made. */
async function createGrace(): Promise<unknown>
{
    return await Auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", firstName: "Grace" }));
}

/** The users rows the INSERTs sent so far. */
function insertedUserCount(wiring: AuthTestWiring): number
{
    return wiring.database.insertedRowsSoFar().filter((insertedRow) => insertedRow.tableName === TestUsersTable.TABLE_NAME).length;
}

/** Runs `work` while a `beginTransaction()` handle is open on the users table's connection, and rolls the handle back after. */
async function besideAnOpenHandle<ResultType>(wiring: AuthTestWiring, work: () => Promise<ResultType>): Promise<ResultType>
{
    const handle = await wiring.database.manager.connection().beginTransaction();

    try
    {
        return await work();
    }
    finally
    {
        await handle.rollback();
    }
}

/** That `refusal` is the one a handle open in the scope gives `Auth.createUser()`. */
function expectHandleRefusal(refusal: AuthInTransactionError): void
{
    expect(refusal.call).toBe("Auth.createUser()");
    expect(refusal.refusal).toBe(AuthTransactionRefusal.ManualHandleOpen);
}

describe("Auth.createUser() from each place an application runs code", () =>
{
    test("in a request, through the kernel, the user is created and UserCreatedEvent is dispatched", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.webRoute("POST", "/sign-up", async (context: RouteContext): Promise<HttpResponse> =>
        {
            await createGrace();

            return context.response.noContent();
        });

        const answer = await wiring.client().send("POST", "/sign-up");

        expect(answer.response.status).toBe(204);
        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.onlyEventOf(UserCreatedEvent).userId).toBe(101);
    });

    test("in a console command's scope, the user is created and the event dispatched", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await runInTestRequestScope(createGrace, { channel: RequestScopeChannel.CONSOLE });

        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });

    test("in a job's attempt, run by the job runtime with the manager injected, the user is created and the event dispatched", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const kernel = JobKernelHarness.kernelOver(wiring.container);

        const attempt = await kernel.runAttempt(JobKernelHarness.attemptAt(
            authAppTree.classKeyOf("UsersCasesCreateUserJob"),
            { payload: { email: "grace@example.test", opensHandleFirst: false } }
        ));

        JobKernelHarness.requireOutcome(attempt, "finished");
        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });

    test("in out-of-band work run through container.runInScope(), the user is created and the event dispatched", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.container.runInScope(createGrace);

        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });

    test("outside any scope, as in a script, the user is created and the event dispatched", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await createGrace();

        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });
});

describe("Auth.createUser() beside a beginTransaction() handle, in each scope", () =>
{
    test("in a request, a handle open in the request refuses the call, and no user is created", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const refusals: AuthInTransactionError[] = [];

        wiring.webRoute("POST", "/sign-up-beside-a-handle", async (context: RouteContext): Promise<HttpResponse> =>
        {
            refusals.push(await besideAnOpenHandle(wiring, async () => await FailureCapture.rejection(createGrace, AuthInTransactionError)));

            return context.response.noContent();
        });

        await wiring.client().send("POST", "/sign-up-beside-a-handle");

        expect(refusals).toHaveLength(1);
        expectHandleRefusal(refusals[0]!);
        expect(insertedUserCount(wiring)).toBe(0);
    });

    test("in a console command's scope, a handle open in it refuses the call", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await runInTestRequestScope(
            async () => await besideAnOpenHandle(wiring, async () => await FailureCapture.rejection(createGrace, AuthInTransactionError)),
            { channel: RequestScopeChannel.CONSOLE }
        );

        expectHandleRefusal(refusal);
        expect(insertedUserCount(wiring)).toBe(0);
    });

    test("in a job's attempt, a handle the job opened refuses the call, and the attempt ends with that refusal", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const kernel = JobKernelHarness.kernelOver(wiring.container);

        const attempt = await kernel.runAttempt(JobKernelHarness.attemptAt(
            authAppTree.classKeyOf("UsersCasesCreateUserJob"),
            { payload: { email: "grace@example.test", opensHandleFirst: true } }
        ));

        expectHandleRefusal(JobKernelHarness.errorOf(attempt, AuthInTransactionError));
        expect(insertedUserCount(wiring)).toBe(0);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("in out-of-band work, a handle open in it refuses the call", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await wiring.container.runInScope(
            async () => await besideAnOpenHandle(wiring, async () => await FailureCapture.rejection(createGrace, AuthInTransactionError))
        );

        expectHandleRefusal(refusal);
        expect(insertedUserCount(wiring)).toBe(0);
    });

    test("outside any scope a handle cannot be seen, so the call is not refused, and the insert is sent on a connection of its own, outside the handle's transaction", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await besideAnOpenHandle(wiring, createGrace);

        const connectionTexts = wiring.database.statements().map((statement) => statement.text);
        const handleBegin = connectionTexts.indexOf("begin");
        const handleRollback = connectionTexts.indexOf("rollback");
        const insertAt = connectionTexts.findIndex((statementText) => statementText.startsWith("insert into \"users\""));

        // Statements are listed connection by connection: the handle's
        // connection sent only its BEGIN and ROLLBACK, and the insert came
        // on another connection, outside them.
        expect(insertedUserCount(wiring)).toBe(1);
        expect(handleRollback).toBe(handleBegin + 1);
        expect(insertAt).not.toBe(handleBegin + 1);
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });
});

describe("Auth.createUser() from work that outlived its request", () =>
{
    test("the user is created, and UserCreatedEvent is refused by the dispatcher, logged on the Events channel, and heard by no listener", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const requestEnded = Promise.withResolvers<void>();
        const leftRunning = await runInEndingTestRequestScope(() => LeftRunningWork.startAfter(requestEnded.promise, createGrace));

        requestEnded.resolve();
        await leftRunning.settled;
        await flushTestLogger();

        const refusedDeliveries = wiring.log.records().filter((record) => record.channel === "Events" && record.level === LogLevel.ERROR);

        expect(insertedUserCount(wiring)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
        expect(refusedDeliveries).toHaveLength(1);
        expect(refusedDeliveries[0]?.context["event"]).toBe("UserCreatedEvent");
    });
});
