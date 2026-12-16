import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { ProcessStreamCapture } from "#voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { Application } from "#voltis/modules/System/Application";

/**
 * Events through a genuinely booted application: a real
 * `Application.boot()` over the composed `live-app` fixture with the
 * Ledger and Audit modules composed in, a real HTTP server and console
 * kernel, and the live database underneath.
 *
 * What only this assembly shows is when a delivery happens against a real
 * COMMIT. The Ledger module's witness asks a second connection, on a pool
 * of its own that no transaction of the request runs on, how many rows it
 * can see as each event arrives: a row is visible there only once it has
 * been committed, so a delivery that reports one came after the COMMIT,
 * and the same question asked from inside the transaction answers none.
 * A real rollback, a real savepoint's rollback, a real serialization
 * failure and a really terminated connection each withhold what their
 * work recorded. And another module's listener writes a row of its own by
 * committing, on a pool of one, which only works if the connection went
 * back before the listeners ran.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "events" });

/**
 * The Ledger and Audit modules, with the shared bases they extend,
 * composed in at the paths their files are committed under.
 */
const EVENTS_MODULE_FILES: readonly string[] = [
    "modules/Audit/Application/Listeners/RecordAccountOpening.ts",
    "modules/Audit/Application/Listeners/RecordAccountRenaming.ts",
    "modules/Audit/AuditModule.ts",
    "modules/Audit/Infrastructure/Persistence/AuditEntryRepository.ts",
    "modules/Audit/Infrastructure/Persistence/Schema/AuditEntriesTable.ts",
    "modules/Ledger/Application/Contracts/AccountRepositoryInterface.ts",
    "modules/Ledger/Application/Contracts/LedgerProbeInterface.ts",
    "modules/Ledger/Application/Events/AccountOpenedEvent.ts",
    "modules/Ledger/Application/Events/AccountRenamedEvent.ts",
    "modules/Ledger/Application/Events/LedgerPublisher.ts",
    "modules/Ledger/Application/Events/StatementIssuedEvent.ts",
    "modules/Ledger/Application/Exceptions/DemandedRollbackException.ts",
    "modules/Ledger/Application/Listeners/LedgerWitness.ts",
    "modules/Ledger/Application/Services/AccountBook.ts",
    "modules/Ledger/Application/Services/DeliveryLog.ts",
    "modules/Ledger/Domain/Entities/Account.ts",
    "modules/Ledger/Domain/Events/AccountOpened.ts",
    "modules/Ledger/Domain/Events/AccountRenamed.ts",
    "modules/Ledger/Infrastructure/Persistence/AccountRepository.ts",
    "modules/Ledger/Infrastructure/Persistence/Schema/AccountsTable.ts",
    "modules/Ledger/Infrastructure/Providers/LedgerServiceProvider.ts",
    "modules/Ledger/Infrastructure/Services/PostgresLedgerProbe.ts",
    "modules/Ledger/Interface/Commands/IssueStatementUnscopedCommand.ts",
    "modules/Ledger/Interface/Commands/OpenAccountCommand.ts",
    "modules/Ledger/Interface/Controllers/LedgerController.ts",
    "modules/Ledger/Interface/Routes/ledger.routes.ts",
    "modules/Ledger/LedgerModule.ts",
    "shared/Application/Events/ApplicationEvent.ts",
    "shared/Application/Events/Publisher.ts",
    "shared/Application/Listeners/Listener.ts",
    "shared/Application/Listeners/Subscriber.ts",
    "shared/Application/Services/Service.ts",
    "shared/Domain/AggregateRoot.ts",
    "shared/Domain/DomainEvent.ts",
    "shared/Infrastructure/Persistence/AggregateRepository.ts",
    "shared/Infrastructure/Persistence/TableRepository.ts",
];

type LedgerDelivery = {
    readonly event: string;
    readonly owner: string;
    readonly accountId: number;
    readonly rowsVisibleElsewhere: number;
    readonly insideScope: boolean;
};

/**
 * The default connection the case names, shaped by `primaryOverrides`,
 * and the `observer` connection the witness reads through, on its own
 * pool.
 */
function ledgerConfig(
    applicationName: string,
    primaryOverrides: Partial<DatabaseConnectionConfig> = {},
    transactions: DatabaseConfigShape["transactions"] = undefined
): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        ...(transactions === undefined ? {} : { transactions: transactions }),
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: applicationName, ...primaryOverrides }),
            observer: harness.connectionConfigEntry({ applicationName: `${applicationName}-observer` }),
        },
    };
}

/** The live app with the Ledger and Audit modules composed in, booted and served. */
async function serveLedgerApp(databaseConfig: DatabaseConfigShape): Promise<Application>
{
    return await LiveApp.serve(await LiveApp.compose(databaseConfig, LiveApp.overridesAtTheirPaths(EVENTS_MODULE_FILES)));
}

/** Every delivery the served app's witness has heard, in order. */
async function deliveriesHeardBy(application: Application): Promise<readonly LedgerDelivery[]>
{
    return (await LiveApp.sendJson<readonly LedgerDelivery[]>(application, "GET", "/ledger/deliveries")).body;
}

/** The accounts the server holds, read on the harness's own connection, as [id, owner]. */
async function storedAccounts(): Promise<readonly (readonly [number, string])[]>
{
    const stored = await harness.adminExecute("select id, owner from voltis_live_events_accounts order by id");

    return stored.rows.map((row) => [Number(row["id"]), String(row["owner"])] as const);
}

/** The notes the audit trail holds, read on the harness's own connection. */
async function storedAuditNotes(): Promise<readonly string[]>
{
    const stored = await harness.adminExecute("select note from voltis_live_events_audit_entries order by id");

    return stored.rows.map((row) => String(row["note"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_events_accounts (
            id bigint generated always as identity primary key,
            owner text not null
        );
        create table voltis_live_events_audit_entries (
            id bigint generated always as identity primary key,
            note text not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(
        "truncate voltis_live_events_accounts, voltis_live_events_audit_entries restart identity"
    );
});

afterAll(async () => {
    await harness.stop();
});

describe("events through a booted application against voltis_test", () => {
    LiveApp.installTeardown();

    describe("a domain event is released once its commit has stood", () => {
        liveTest("a lone INSERT: its listener runs in the request, carrying the id the database assigned, with the row already visible to another connection", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-lone"));

            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts", { owner: "ada" });

            expect(opened.status).toBe(201);
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
            expect(await storedAccounts()).toEqual([[opened.body.id, "ada"]]);
        });

        liveTest("a commit in a transaction of its own: each aggregate's event is released after its COMMIT, in commit order, with both rows already visible to another connection", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-own-transaction"));

            const opened = await LiveApp.sendJson(application, "POST", "/ledger/accounts/pair", { first: "ada", second: "grace" });

            expect(opened.status).toBe(201);
            expect((await deliveriesHeardBy(application)).map((delivery) => [delivery.owner, delivery.rowsVisibleElsewhere])).toEqual([
                ["ada", 1],
                ["grace", 1],
            ]);
        });

        liveTest("a flush inside transactional(): nothing reaches a listener, and no row reaches another connection, until the COMMIT, after which both have", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-flush"));

            const opened = await LiveApp.sendJson<{ readonly id: number; readonly heardBeforeCommit: number; readonly visibleBeforeCommit: number }>(
                application,
                "POST",
                "/ledger/accounts/in-transaction",
                { owner: "ada" }
            );

            expect(opened.status).toBe(201);
            expect(opened.body.heardBeforeCommit).toBe(0);
            expect(opened.body.visibleBeforeCommit).toBe(0);
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });

        liveTest("an UPDATE: the renaming reaches its listener with the row's new value visible to another connection", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-update"));
            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts", { owner: "ada" });

            const renamed = await LiveApp.sendJson(application, "PUT", `/ledger/accounts/${opened.body.id}`, { owner: "lovelace" });

            expect(renamed.status).toBe(200);
            expect((await deliveriesHeardBy(application)).at(-1)).toEqual(
                { event: "AccountRenamed", owner: "lovelace", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true }
            );
        });

        liveTest("a command's commit: its listener runs in the command's own scope, once the row is visible to another connection", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-command"));

            const result = await application.callCommand("ledger:open", ["grace"]);

            expect(result).toEqual({ exitCode: 0 });
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "grace", accountId: 1, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });
    });

    describe("what stops a domain event being released", () => {
        liveTest("a real rollback withholds it, and it waits on the aggregate: the same account committed afterwards releases it once, carrying the id of the row that stood", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-rollback"));

            const opened = await LiveApp.sendJson<{ readonly id: number; readonly heardAfterRollback: number }>(
                application,
                "POST",
                "/ledger/accounts/after-rollback",
                { owner: "ada" }
            );

            // The rolled-back attempt spent the identity's first value.
            expect(opened.status).toBe(201);
            expect(opened.body).toEqual({ id: 2, heardAfterRollback: 0 });
            expect(await storedAccounts()).toEqual([[2, "ada"]]);
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: 2, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });

        liveTest("a real serialization failure retries the transaction: the event the first attempt's rollback put back is released once, carrying the id the second attempt's row took", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-retry"));

            const opened = await LiveApp.sendJson<{ readonly id: number; readonly attempts: number }>(
                application,
                "POST",
                "/ledger/accounts/retried",
                { owner: "ada" }
            );

            expect(opened.status).toBe(201);
            expect(opened.body).toEqual({ id: 2, attempts: 2 });
            expect(await storedAccounts()).toEqual([[2, "ada"]]);
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: 2, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });

        liveTest("a real savepoint's rollback withholds the event of the flush inside it, while the COMMIT around it releases the other", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-savepoint"));

            const opened = await LiveApp.sendJson(application, "POST", "/ledger/accounts/beside-failed-savepoint", { kept: "kept", lost: "lost" });

            expect(opened.status).toBe(201);
            expect((await storedAccounts()).map(([, owner]) => owner)).toEqual(["kept"]);
            expect((await deliveriesHeardBy(application)).map((delivery) => [delivery.event, delivery.owner, delivery.rowsVisibleElsewhere])).toEqual([
                ["AccountOpened", "kept", 1],
            ]);
        });

        liveTest("a connection the server terminates before the COMMIT withholds it, with nothing stored, and the pool serves the next request", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-terminated"));

            const lost = await LiveApp.sendJson(application, "POST", "/ledger/accounts/losing-connection", { owner: "lost" });

            expect(lost.status).toBe(500);
            expect(await storedAccounts()).toEqual([]);
            expect(await deliveriesHeardBy(application)).toEqual([]);

            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts", { owner: "next" });

            expect(opened.status).toBe(201);
            expect((await deliveriesHeardBy(application)).map((delivery) => delivery.owner)).toEqual(["next"]);
        });
    });

    describe("a failing listener cannot undo a commit that has stood", () => {
        liveTest("under the log failure mode: the failure is logged, naming the listener and the event, the row stands, and the request succeeds", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-log-mode"));
            const capturedLogs = LiveApp.captureLogger();

            const opened = await LiveApp.sendJson(application, "POST", "/ledger/accounts", { owner: "explosive" });

            await log().flush();

            const failedHooks = capturedLogs.records().filter((record) => record.level === LogLevel.ERROR);

            expect(opened.status).toBe(201);
            expect(await storedAccounts()).toEqual([[1, "explosive"]]);
            expect(failedHooks).toHaveLength(1);
            expect(failedHooks[0]!.context["error"]).toBe("LedgerWitness's handler for AccountOpened failed handling AccountOpened after its commit had stood: Error: The ledger witness failed.");
            // The failure stopped that event's delivery, publication included.
            expect(await storedAuditNotes()).toEqual([]);
        });

        liveTest("under the throw failure mode: the request fails, and the row stands all the same", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-throw-mode", {}, { afterCommitHookFailure: "throw" }));

            const opened = await LiveApp.sendJson(application, "POST", "/ledger/accounts", { owner: "explosive" });

            expect(opened.status).toBe(500);
            expect(await storedAccounts()).toEqual([[1, "explosive"]]);
            expect(await deliveriesHeardBy(application)).toEqual([]);
        });
    });

    describe("events declared on a commit or a transaction", () => {
        liveTest("on a lone INSERT's commit: delivered behind the domain event, its function reading the id the database assigned", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-declared-commit"));

            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts/with-statement", { owner: "ada" });

            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
                { event: "StatementIssuedEvent", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });

        liveTest("on transactional(): delivered after the COMMIT, behind the domain event its work released, its function receiving what the work returned", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-declared-transaction"));

            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts/with-transaction-statement", { owner: "ada" });

            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "AccountOpened", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
                { event: "StatementIssuedEvent", owner: "ada", accountId: opened.body.id, rowsVisibleElsewhere: 1, insideScope: true },
            ]);
        });

        liveTest("on a commit outside any request scope, inside a transaction: held for its COMMIT, then delivered outside any scope with the row visible to another connection", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-unscoped-commit"));

            const result = await application.callCommand("ledger:issue-unscoped", ["hopper"]);

            expect(result).toEqual({ exitCode: 0 });
            expect(await storedAccounts()).toEqual([[1, "hopper"]]);
            expect(await deliveriesHeardBy(application)).toEqual([
                { event: "StatementIssuedEvent", owner: "hopper", accountId: 0, rowsVisibleElsewhere: 1, insideScope: false },
            ]);
        });

        liveTest("regression: on a commit outside any request scope, inside a transaction that rolls back: dropped with the work, so a listener never hears of a row that does not exist", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-unscoped-rollback"));

            const captured = await ProcessStreamCapture.during(() => application.callCommand("ledger:issue-unscoped", ["hopper", "--fail"]));

            expect(captured.result).toEqual({ exitCode: 1 });
            expect(captured.stderr).toContain("The ledger work asked for its transaction to roll back.");
            expect(await storedAccounts()).toEqual([]);
            expect(await deliveriesHeardBy(application)).toEqual([]);
        });
    });

    describe("a domain event published to another module", () => {
        liveTest("both forms reach the other module's listeners, which write rows of their own by committing, from the ids the commits stamped", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-publish"));

            const opened = await LiveApp.sendJson<{ readonly id: number }>(application, "POST", "/ledger/accounts", { owner: "ada" });

            await LiveApp.sendJson(application, "PUT", `/ledger/accounts/${opened.body.id}`, { owner: "lovelace" });

            expect(await storedAuditNotes()).toEqual([
                `opened ${opened.body.id} for ada`,
                `renamed ${opened.body.id} to lovelace`,
            ]);
        });

        liveTest("a savepoint's rollback publishes nothing for the work it undid: the other module's listener hears only of what stood", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-publish-rollback"));

            await LiveApp.sendJson(application, "POST", "/ledger/accounts/beside-failed-savepoint", { kept: "kept", lost: "lost" });

            expect(await storedAuditNotes()).toEqual(["opened 1 for kept"]);
        });

        liveTest("a listener that commits, on a pool of one, inside a request that committed: the transaction's connection went back before the listeners ran, so the second commit gets it", async () => {
            const application = await serveLedgerApp(ledgerConfig("voltis-live-events-pool-of-one", { pool: { min: 0, max: 1, acquireTimeoutMs: 2_000 } }));

            const opened = await LiveApp.sendJson<{ readonly id: number; readonly heardBeforeCommit: number }>(
                application,
                "POST",
                "/ledger/accounts/in-transaction",
                { owner: "ada" }
            );

            expect(opened.status).toBe(201);
            expect(await storedAuditNotes()).toEqual([`opened ${opened.body.id} for ada`]);
        });
    });
});
