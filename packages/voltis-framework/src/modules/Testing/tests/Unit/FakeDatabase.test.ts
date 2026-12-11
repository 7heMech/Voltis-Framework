import { afterEach, describe, expect, test } from "bun:test";
import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { hasGlobalEventDispatcher } from "#voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";

import { AfterCommitHookError } from "#voltis/modules/Database/Errors/AfterCommitHookError";
import { DatabaseClosedError } from "#voltis/modules/Database/Errors/DatabaseClosedError";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { DatabaseNotConfiguredError } from "#voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { UnknownConnectionError } from "#voltis/modules/Database/Errors/UnknownConnectionError";
import { ensureTestLoggerBootstrapped, flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { getGlobalDatabaseManager, hasGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine, hasGlobalUnitOfWorkEngine } from "#voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { FakeConnectionPreparer, FakeDatabaseOptions } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";

/**
 * The shared fake database every suite without a server builds its
 * manager on: the tree it generates, what it records of each
 * statement, the order its answers are tried in, and what binding and
 * releasing it does to the global slots. The rule and ORM layers over
 * it have their own suites.
 */

// The manager logs its shutdown, which every case's release reaches.
ensureTestLoggerBootstrapped();

const fakesToRelease: FakeDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

function createFake(options: FakeDatabaseOptions = {}): FakeDatabase
{
    const database = FakeDatabase.create(options);

    fakesToRelease.push(database);

    return database;
}

function bindFake(options: FakeDatabaseOptions = {}): FakeDatabase
{
    const database = FakeDatabase.bind(options);

    fakesToRelease.push(database);

    return database;
}

function captureFailure(work: () => unknown): unknown
{
    try
    {
        work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to throw, but it returned");
}

afterEach(async () =>
{
    for (const database of fakesToRelease.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("FakeDatabase", () => {
    describe("the tree it generates", () => {
        test("one primary connection by default, the one the manager hands out unnamed — an unsplit entry runs on the write side", async () => {
            const database = createFake();

            await database.manager.connection().select("select 1");

            expect(database.statements().map((statement) => [statement.connectionName, statement.side])).toEqual([["primary", "write"]]);
        });

        test("withReadReplica splits primary, so a read runs on the replica side and a write on the primary side", async () => {
            const database = createFake({ withReadReplica: true });
            const connection = database.manager.connection();

            await connection.select("select from the replica");
            await connection.statement("update on the primary");

            expect(database.statements({ side: "read" }).map((statement) => statement.text)).toEqual(["select from the replica"]);
            expect(database.statements({ side: "write" }).map((statement) => statement.text)).toEqual(["update on the primary"]);
        });

        test("primaryOverrides merge over the generated primary entry, keeping its coordinates", async () => {
            const database = createFake({ primaryOverrides: { applicationName: "overridden-name" } });

            await database.manager.connection().select("select 1");

            const resolution = database.driver.recordedResolutions[0];

            expect(resolution?.configuration.applicationName).toBe("overridden-name");
            expect(resolution?.configuration.host).toBe("primary.internal");
        });

        test("extraConnections are reached by name, and their statements carry it", async () => {
            const database = createFake({
                extraConnections: { analytics: { driver: "postgres", host: "analytics.internal", database: "metrics_db", username: "app_user" } },
            });

            await database.manager.connection("analytics").select("select from analytics");

            expect(database.statements().map((statement) => statement.connectionName)).toEqual(["analytics"]);
        });

        test("a null defaultConnection declares no default, so the unnamed connection is refused", () => {
            const database = createFake({ defaultConnection: null });

            expect(captureFailure(() => database.manager.connection())).toBeInstanceOf(DatabaseNotConfiguredError);
        });

        test("a suite's own connections and default in databaseConfig replace the generated ones whole", async () => {
            const database = createFake({
                databaseConfig: {
                    default: "reporting",
                    connections: { reporting: { driver: "postgres", host: "reporting.internal", database: "reports", username: "app_user" } },
                },
            });

            await database.manager.connection().select("select a report");

            expect(database.statements().map((statement) => statement.connectionName)).toEqual(["reporting"]);
            expect(captureFailure(() => database.manager.connection("primary"))).toBeInstanceOf(UnknownConnectionError);
        });

        test("the fallback application name reaches each connection's target, and has a default of its own", async () => {
            const named = createFake({ fallbackApplicationName: "suite-app" });
            const unnamed = createFake();

            await named.manager.connection().select("select 1");
            await unnamed.manager.connection().select("select 1");

            expect(named.driver.recordedResolutions[0]?.fallbackApplicationName).toBe("suite-app");
            expect(unnamed.driver.recordedResolutions[0]?.fallbackApplicationName).toBe(FakeDatabase.DEFAULT_FALLBACK_APPLICATION_NAME);
        });
    });

    describe("options that contradict each other are refused, never silently dropped", () => {
        test.each([
            ["withReadReplica", { withReadReplica: true }],
            ["primaryOverrides", { primaryOverrides: { applicationName: "x" } }],
            ["extraConnections", { extraConnections: { other: { driver: "postgres", host: "other.internal" } } }],
        ] as const)("%s beside databaseConfig.connections", (_option, generatedShape) => {
            const failure = captureFailure(() => FakeDatabase.create({
                ...generatedShape,
                databaseConfig: { connections: { primary: { driver: "postgres", host: "own.internal" } } },
            }));

            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toContain("none can stand beside databaseConfig.connections");
        });

        test("defaultConnection beside databaseConfig.default", () => {
            const failure = captureFailure(() => FakeDatabase.create({ defaultConnection: "primary", databaseConfig: { default: "primary" } }));

            expect((failure as Error).message).toContain("defaultConnection and databaseConfig.default name the same setting");
        });

        test("withUnitOfWork on create(), which binds nothing", () => {
            const failure = captureFailure(() => FakeDatabase.create({ withUnitOfWork: true }));

            expect((failure as Error).message).toContain("withUnitOfWork belongs to bind()");
        });
    });

    describe("what it records", () => {
        test("each statement carries its connection's name, side, place in the open order, text and bound values", async () => {
            const database = createFake({ withReadReplica: true });
            const connection = database.manager.connection();

            await connection.select("select by key", [7]);
            await connection.statement("update by key", [8]);

            expect(database.statements()).toEqual([
                { connectionName: "primary", side: "read", connectionNumber: 1, text: "select by key", parameters: [7] },
                { connectionName: "primary", side: "write", connectionNumber: 2, text: "update by key", parameters: [8] },
            ]);
        });

        test("statements come back connection by connection in the order the connections opened, not in the order they ran", async () => {
            const database = createFake({ withReadReplica: true });
            const connection = database.manager.connection();

            await connection.select("first read");
            await connection.statement("the write");
            await connection.select("second read");

            expect(database.statements().map((statement) => statement.text)).toEqual(["first read", "second read", "the write"]);
        });

        test("statements() narrows by side, by connection name, or both", async () => {
            const database = createFake({
                withReadReplica: true,
                extraConnections: { analytics: { driver: "postgres", host: "analytics.internal" } },
            });

            await database.manager.connection().select("primary read");
            await database.manager.connection().statement("primary write");
            await database.manager.connection("analytics").statement("analytics write");

            expect(database.statements({ connectionName: "analytics" }).map((statement) => statement.text)).toEqual(["analytics write"]);
            expect(database.statements({ side: "write" }).map((statement) => statement.text)).toEqual(["primary write", "analytics write"]);
            expect(database.statements({ side: "write", connectionName: "primary" }).map((statement) => statement.text)).toEqual(["primary write"]);
        });

        test("connections and connectionsOn() are live lists: a list taken before a connection opens shows it once it has", async () => {
            const database = createFake({ withReadReplica: true });
            const everyConnection = database.connections;
            const readConnections = database.connectionsOn("read");
            const writeConnections = database.connectionsOn("write");

            await database.manager.connection().select("open the read side");

            expect(everyConnection).toHaveLength(1);
            expect(readConnections).toHaveLength(1);
            expect(writeConnections).toHaveLength(0);
            expect(readConnections[0]).toBe(everyConnection[0]!);
        });
    });

    describe("the order a statement's answer is found in", () => {
        test("a preparer scripts every connection as it opens, and every connection already open", async () => {
            const database = createFake({ withReadReplica: true });
            const connection = database.manager.connection();

            await connection.select("open the read side before any script");
            database.prepareEachConnection((fakeConnection) =>
            {
                fakeConnection.scriptResultFor("select the scripted row", { rows: [{ answer: "scripted" }], affectedCount: 1 });
            });

            expect(await connection.select("select the scripted row")).toEqual([{ answer: "scripted" }]);
            expect(await connection.write.select("select the scripted row")).toEqual([{ answer: "scripted" }]);
        });

        test("each connection meets each preparer once, in the order they were added, with what it was opened for", async () => {
            const database = createFake({ withReadReplica: true });
            const meetings: string[] = [];

            database.prepareEachConnection((_connection, opened) =>
            {
                meetings.push(`first:${opened.side}:${opened.connectionNumber}`);
            });
            database.prepareEachConnection((_connection, opened) =>
            {
                meetings.push(`second:${opened.side}:${opened.connectionNumber}`);
            });

            await database.manager.connection().select("open the read side");
            await database.manager.connection().statement("open the write side");
            await database.manager.connection().select("reuse the read side");

            expect(meetings).toEqual(["first:read:1", "second:read:1", "first:write:2", "second:write:2"]);
        });

        test("a test's script beats the answering layer, whichever was installed first", async () => {
            const layeredFirst = createFake();
            const scriptedFirst = createFake();
            const scriptTheRow: FakeConnectionPreparer = (fakeConnection) =>
            {
                fakeConnection.scriptResultFor("select the row", { rows: [{ answer: "the test's" }], affectedCount: 1 });
            };

            layeredFirst.answerUnmatchedStatementsWith(() => ({ rows: [{ answer: "the layer's" }], affectedCount: 1 }));
            layeredFirst.prepareEachConnection(scriptTheRow);
            scriptedFirst.prepareEachConnection(scriptTheRow);
            scriptedFirst.answerUnmatchedStatementsWith(() => ({ rows: [{ answer: "the layer's" }], affectedCount: 1 }));

            expect(await layeredFirst.manager.connection().select("select the row")).toEqual([{ answer: "the test's" }]);
            expect(await scriptedFirst.manager.connection().select("select the row")).toEqual([{ answer: "the test's" }]);
            expect(await layeredFirst.manager.connection().select("select anything else")).toEqual([{ answer: "the layer's" }]);
        });

        test("the layer answers a connection already open when it is installed", async () => {
            const database = createFake();
            const connection = database.manager.connection();

            await connection.select("open the connection");
            database.answerUnmatchedStatementsWith(() => ({ rows: [{ answer: "the layer's" }], affectedCount: 1 }));

            expect(await connection.select("select anything")).toEqual([{ answer: "the layer's" }]);
        });

        test("a layer's null leaves the statement to the default result", async () => {
            const database = createFake({ defaultResult: { rows: [{ answer: "the default" }], affectedCount: 1 } });

            database.answerUnmatchedStatementsWith((statement) =>
                (statement.text.includes("the layer's fragment") ? { rows: [{ answer: "the layer's" }], affectedCount: 1 } : null));

            expect(await database.manager.connection().select("select the layer's fragment")).toEqual([{ answer: "the layer's" }]);
            expect(await database.manager.connection().select("select anything else")).toEqual([{ answer: "the default" }]);
        });

        test("without a defaultResult, the fake connection's own default stands: no rows, the count unreported", async () => {
            const database = createFake();

            expect(await database.manager.connection().statement("update anything")).toBeNull();
        });

        test("a second answering layer is refused, since the first would always answer before it", () => {
            const database = createFake();

            database.answerUnmatchedStatementsWith(() => null);

            const failure = captureFailure(() => database.answerUnmatchedStatementsWith(() => null));

            expect((failure as Error).message).toContain("FakeDatabase takes one answering layer");
        });
    });

    describe("binding and releasing", () => {
        test("create() binds nothing", () => {
            createFake();

            expect(hasGlobalDatabaseManager()).toBe(false);
            expect(hasGlobalUnitOfWorkEngine()).toBe(false);
        });

        test("bind() binds the manager, and leaves the engine's slot alone without withUnitOfWork", () => {
            const database = bindFake();

            expect(getGlobalDatabaseManager()).toBe(database.manager);
            expect(hasGlobalUnitOfWorkEngine()).toBe(false);
        });

        test("bind() with withUnitOfWork binds the engine beside the manager", () => {
            const database = bindFake({ withUnitOfWork: true });

            expect(getGlobalDatabaseManager()).toBe(database.manager);
            expect(getGlobalUnitOfWorkEngine()).toBe(database.engine);
        });

        test("release() shuts the manager down and clears both slots it bound", async () => {
            const database = FakeDatabase.bind({ withUnitOfWork: true });

            await database.release();

            expect(hasGlobalDatabaseManager()).toBe(false);
            expect(hasGlobalUnitOfWorkEngine()).toBe(false);
            expect(captureFailure(() => database.manager.connection())).toBeInstanceOf(DatabaseClosedError);
        });

        test("release() is idempotent: a second call clears nothing, so it never unbinds a fake bound since", async () => {
            const first = FakeDatabase.bind({ withUnitOfWork: true });

            await first.release();

            const second = bindFake({ withUnitOfWork: true });

            await first.release();

            expect(getGlobalDatabaseManager()).toBe(second.manager);
            expect(getGlobalUnitOfWorkEngine()).toBe(second.engine);
        });
    });

    describe("the container and the unit of work", () => {
        test("its container holds its manager under the Database module's typeName, so code that asks the container whether a transaction is open finds this database", async () => {
            const database = createFake();

            expect(database.container.has(DatabaseManager)).toBe(true);
            expect(await database.container.resolve(DatabaseManager)).toBe(database.manager);
            expect(await database.container.resolve<DatabaseManager>("DatabaseManager")).toBe(database.manager);
        });

        test("the engine releases through a dispatcher of its own: registerListeners' listeners hear a commit's events, and without it they reach nobody", async () => {
            class NoteArchivedEvent extends ApplicationEvent {}

            const heard: string[] = [];
            const listening = bindFake({
                withUnitOfWork: true,
                registerListeners: (events) => events.listen(NoteArchivedEvent, () =>
                {
                    heard.push("listener");
                }),
            });

            await runInTestRequestScope(async () => await listening.engine.commit({ events: [new NoteArchivedEvent()] }));

            const unheard = createFake();

            await runInTestRequestScope(async () => await unheard.engine.commit({ events: [new NoteArchivedEvent()] }));

            expect(heard).toEqual(["listener"]);
            expect(hasGlobalEventDispatcher()).toBe(false);
        });

        test("hands the encryption manager and the request-state factory it is given to the wiring", async () => {
            const encryptionManager = makeEncryptionManager();
            const builtStates: DatabaseRequestState[] = [];
            const database = createFake({
                encryptionManager: encryptionManager,
                requestStateFactory: (): DatabaseRequestState =>
                {
                    const state = new DatabaseRequestState();

                    builtStates.push(state);

                    return state;
                },
            });

            const resolvedState = await database.container.resolve(DatabaseRequestState, new RequestScopedInstanceStore());

            expect(await database.container.resolve(EncryptionManager)).toBe(encryptionManager);
            expect(builtStates).toEqual([resolvedState]);
        });

        test("the engine runs under the tree's transactions block: a failing after-commit callback throws under the throw policy", async () => {
            const database = bindFake({ withUnitOfWork: true, databaseConfig: { transactions: { afterCommitHookFailure: "throw" } } });

            const failure = await runInTestRequestScope(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    throw new Error("the callback failed");
                });

                return database.engine.commit().then(() => null, (thrown: unknown) => thrown);
            });

            expect(failure).toBeInstanceOf(AfterCommitHookError);
            expect(((failure as AfterCommitHookError).cause as Error).message).toBe("the callback failed");
        });

        test("without a transactions block, a failing after-commit callback is logged, as the framework's default policy says", async () => {
            const { transport, restore } = installCapturingLogger();

            loggerRestorers.push(restore);

            const database = bindFake({ withUnitOfWork: true });

            await runInTestRequestScope(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    throw new Error("the callback failed");
                });

                await database.engine.commit();
            });
            await flushTestLogger();

            expect(transport.records().some((record) => record.channel === "Database" && record.level === LogLevel.ERROR)).toBe(true);
        });
    });
});
