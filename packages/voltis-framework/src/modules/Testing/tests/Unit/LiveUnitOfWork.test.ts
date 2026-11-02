import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { getGlobalDatabaseManager, hasGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine, hasGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What the live unit-of-work binding does that needs no server: a
 * manager is built without connecting, and a request that only stages,
 * or commits nothing, sends no statement. So binding and releasing,
 * the engine's settings and the outcome a request's scope ends with
 * are all pinned here; what the binding does against Postgres is
 * `LiveHarnessMechanics`'.
 */

const notes = table("voltis_live_unit_notes", { id: idPrimaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

/** Built, never started: nothing here connects. */
const harness = new LiveDatabaseHarness({ fileTag: "unit_binding" });

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const loggerRestorers: (() => void)[] = [];

function bindUnitOfWork(options: Partial<Parameters<typeof LiveUnitOfWork.bind>[1]> = {}): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: "voltis-live-unit-binding", withEncryption: false, ...options });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

/** The request-end report's warnings of staged writes never committed, once the logger has drained. */
async function reportedWarnings(transport: CapturingTransport): Promise<readonly string[]>
{
    await flushTestLogger();

    return transport.records()
        .filter((record) => record.channel === "Database" && record.level === LogLevel.WARN && record.message.includes("never committed"))
        .map((record) => record.message);
}

afterEach(async () =>
{
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }

    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("LiveUnitOfWork", () => {
    test("bind() binds its manager and its engine to the slots the repositories and db() read, and release() clears both", async () => {
        const unitOfWork = bindUnitOfWork();

        expect(getGlobalDatabaseManager()).toBe(unitOfWork.manager);
        expect(getGlobalUnitOfWorkEngine()).toBe(unitOfWork.engine);

        await unitOfWork.release();

        expect([hasGlobalDatabaseManager(), hasGlobalUnitOfWorkEngine()]).toEqual([false, false]);
    });

    test("release() is idempotent: called again once another binding is made, it leaves the newer one bound", async () => {
        const first = bindUnitOfWork();

        await first.release();

        const second = bindUnitOfWork();

        await first.release();

        expect(getGlobalDatabaseManager()).toBe(second.manager);
        expect(getGlobalUnitOfWorkEngine()).toBe(second.engine);
    });

    test("the engine takes the tree's transactions block: under the throw policy, a failing callback fails a commit with nothing to write", async () => {
        const unitOfWork = bindUnitOfWork({ databaseConfig: { transactions: { afterCommitHookFailure: "throw" } } });
        const callbackFailure = new Error("the callback fails");

        const refusal = await unitOfWork.inRequest(async () =>
        {
            unitOfWork.engine.afterCommit(() =>
            {
                throw callbackFailure;
            });

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), AfterCommitHookError);
        });

        expect(refusal.cause).toBe(callbackFailure);
    });

    test("inRequest() ends its scope with the outcome stated: completed, a staged write never committed is reported; failed, nothing is", async () => {
        const transport = captureLogs();
        const unitOfWork = bindUnitOfWork();
        const repository = new NoteRepository();

        await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ body: "staged, never committed" }));
        });

        expect(await reportedWarnings(transport)).toHaveLength(1);

        await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ body: "staged in a request that threw" }));
        }, { outcome: "failed", reason: "threw" });

        expect(await reportedWarnings(transport)).toHaveLength(1);
    });

    test("a request whose work throws still ends with the outcome stated, and the throw reaches the caller", async () => {
        const transport = captureLogs();
        const unitOfWork = bindUnitOfWork();
        const repository = new NoteRepository();
        const workFailure = new Error("the work fails after staging");

        const caught = await FailureCapture.rejection(async () => await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ body: "staged before the throw" }));

            throw workFailure;
        }));

        // The outcome stated was the default, completed, so the report ran.
        expect(caught).toBe(workFailure);
        expect(await reportedWarnings(transport)).toHaveLength(1);
    });
});
