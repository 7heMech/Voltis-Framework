import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { StagedWritesPendingError } from "#voltis/modules/Database/Errors/StagedWritesPendingError";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { UnitOfWorkGateway } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { ManualDatabaseTransaction } from "#voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import type { UnitOfWorkOperation } from "#voltis/modules/Database/Types/UnitOfWorkOperation";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The unit of work's life across request scopes. Out-of-band work run
 * through `container.runInScope()` gets a scope that ends with the
 * work's outcome, so what a request's end does — the unit of work's
 * report of staged writes never committed and of after-commit
 * callbacks no commit took, the sweep of a leaked manual transaction —
 * happens for it too. A frame opened by hand whose
 * store is never disposed never reaches that end, which is why the
 * runner exists.
 *
 * Outside any scope, reads hand back untracked objects, commit(),
 * discard() and clear() do nothing, transactional() runs, and every
 * call that needs the scope's unit of work is refused. A call that
 * starts after its scope has ended is refused before it sends anything,
 * and a read whose scope ends while its statement runs is refused once
 * its rows are back. Within a scope, unstage() takes back what stage()
 * did, discard() drops the staged writes and leaves tracking alone, and
 * clear() is refused while writes are staged.
 */

const accounts = table("accounts", { id: idPrimaryKey(), email: text() });

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

const agents = table("agents", { id: idPrimaryKey(), name: text() });
const tickets = table("tickets", {
    id: idPrimaryKey(),
    code: text().unique(),
    subject: text(),
    agentId: foreignId((): ReferencedColumn => agents.id),
    version: integer().default(1),
    ...softDeletes(),
}, { softDeletes: true, versionColumn: true });
const wallets = table("wallets", { id: idPrimaryKey(), owner: text() });
const walletCards = table("wallet_cards", { id: idPrimaryKey(), walletId: foreignId((): ReferencedColumn => wallets.id), label: text() });

/** A table repository offering every verb the unit of work has: the table has both options, and one relation. */
class TicketRepository extends TableRepository<typeof tickets>
{
    protected readonly table = tickets;

    public readonly relations = relations(tickets, { agent: belongsTo(agents, tickets.agentId) });
}

type TicketRow = Awaited<ReturnType<TicketRepository["findOrFail"]>>;

class WalletCard extends Entity<number>
{
    private readonly label: string;

    private constructor(identity: Identity<number>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static reconstitute(id: number, label: string): WalletCard
    {
        return new WalletCard(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }
}

class Wallet extends AggregateRoot<number>
{
    private owner: string;
    private readonly cards: WalletCard[];

    private constructor(identity: Identity<number>, owner: string, cards: WalletCard[])
    {
        super(identity);
        this.owner = owner;
        this.cards = cards;
    }

    public static reconstitute(id: number, owner: string, cards: WalletCard[]): Wallet
    {
        return new Wallet(Identity.of(id), owner, cards);
    }

    public getOwner(): string
    {
        return this.owner;
    }

    public getCards(): readonly WalletCard[]
    {
        return this.cards;
    }

    public handOver(owner: string): void
    {
        this.owner = owner;
    }
}

type WalletParts = { readonly cards: WalletCard[] };

/** An aggregate repository whose root owns one kind of part, read in a statement after the root's. */
class WalletRepository extends AggregateRepository<typeof wallets, Wallet, WalletParts>
{
    protected readonly table = wallets;

    protected override readonly parts = parts(wallets, {
        cards: ownsMany(walletCards, {
            via: walletCards.walletId,
            children: (wallet: Wallet) => wallet.getCards(),
            toDomain: (row) => WalletCard.reconstitute(row.id, row.label),
            toRow: (card) => ({ label: card.getLabel() }),
        }),
    });

    protected toDomain(row: InferRow<typeof wallets>, walletParts: WalletParts): Wallet
    {
        return Wallet.reconstitute(row.id, row.owner, walletParts.cards);
    }

    protected toRow(wallet: Wallet): InferInsert<typeof wallets>
    {
        return { owner: wallet.getOwner() };
    }
}

/** How an operation is called late, or outside any scope, given a ticket the request loaded. */
type OperationCall = (repository: TicketRepository, ticket: TicketRow) => Promise<unknown> | unknown;

/**
 * One call of every operation the unit of work names, keyed by it, so
 * a new operation does not compile here until it is given one. Each
 * reaches its operation through the path application code takes: the
 * repository's verbs, and the gateway the base classes' commit methods
 * delegate to.
 */
const OPERATION_CALLS: Record<UnitOfWorkOperation, OperationCall> = {
    "stage()": (repository, ticket) => repository.stage(ticket),
    "remove()": (repository, ticket) => repository.remove(ticket),
    "hardDelete()": (repository, ticket) => repository.hardDelete(ticket),
    "restore()": (repository, ticket) => repository.restore(ticket),
    "unstage()": (repository, ticket) => repository.unstage(ticket),
    "afterCommit()": () => UnitOfWorkGateway.afterCommit(() => undefined),
    "commit()": async () => await UnitOfWorkGateway.commit(),
    "discard()": () => UnitOfWorkGateway.discard(),
    "clear()": () => UnitOfWorkGateway.clear(),
    "transactional()": async () => await UnitOfWorkGateway.transactional(async () => "done"),
    "versionOf()": (repository, ticket) => repository.versionOf(ticket),
    "expectVersion()": (repository, ticket) => repository.expectVersion(ticket, 1),
    "find()": async (repository) => await repository.find(2),
    "findOrFail()": async (repository) => await repository.findOrFail(1),
    "findMany()": async (repository) => await repository.findMany([1, 2]),
    "all()": async (repository) => await repository.all(),
    "get()": async (repository) => await repository.query().get(),
    "first()": async (repository) => await repository.query().first(),
    "firstOrFail()": async (repository) => await repository.query().firstOrFail(),
    "paginate()": async (repository) => await repository.query().paginate({ size: 10 }),
    "paginateByOffset()": async (repository) => await repository.query().paginateByOffset({ page: 1, size: 10 }),
    "chunk()": async (repository) => await repository.query().chunk(10).next(),
    "load()": async (repository, ticket) => await repository.load(ticket, repository.relations.agent),
    "firstOrCreate()": async (repository) => await repository.firstOrCreate({ code: "SCN-1" }, { subject: "Scanner", agentId: 7 }),
    "updateOrCreate()": async (repository) => await repository.updateOrCreate({ code: "PRN-1" }, { subject: "Printer, jammed", agentId: 7 }),
};

/** Every operation with its call, in a list `test.each` takes. */
const EVERY_OPERATION_CALL = (Object.keys(OPERATION_CALLS) as UnitOfWorkOperation[])
    .map((operation): [UnitOfWorkOperation, OperationCall] => [operation, OPERATION_CALLS[operation]]);

/**
 * What each operation does outside any request scope, with the unit of
 * work bound: refused for want of a unit of work to stage into or to
 * read a record from, nothing at all where nothing can have been
 * staged, and otherwise run, reads handing back untracked objects.
 */
const FRAMELESS_OUTCOMES: Record<UnitOfWorkOperation, "refused" | "does nothing" | "runs"> = {
    "stage()": "refused",
    "remove()": "refused",
    "hardDelete()": "refused",
    "restore()": "refused",
    "unstage()": "refused",
    "afterCommit()": "refused",
    "versionOf()": "refused",
    "expectVersion()": "refused",
    "commit()": "does nothing",
    "discard()": "does nothing",
    "clear()": "does nothing",
    "transactional()": "runs",
    "find()": "runs",
    "findOrFail()": "runs",
    "findMany()": "runs",
    "all()": "runs",
    "get()": "runs",
    "first()": "runs",
    "firstOrFail()": "runs",
    "paginate()": "runs",
    "paginateByOffset()": "runs",
    "chunk()": "runs",
    "load()": "runs",
    "firstOrCreate()": "runs",
    "updateOrCreate()": "runs",
};

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake database, bound under a logger that captures what it writes. */
function bindDatabaseCapturingLogs(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return { database: database, transport: transport };
}

/** The contexts of the request-end warnings about staged writes never committed. */
async function stagedButUncommittedReports(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await flushTestLogger();

    return transport.records()
        .map((record) => record.context)
        .filter((context) => context !== undefined && "stagedWriteCount" in context);
}

/** The contexts of the request-end warnings about after-commit callbacks no commit took. */
async function waitingCallbackReports(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await flushTestLogger();

    return transport.records()
        .map((record) => record.context)
        .filter((context) => context !== undefined && "waitingCallbackCount" in context);
}

/** Stages a new account, as out-of-band work that forgets to commit does. */
function stageNewAccount(): void
{
    const repository = new AccountRepository();

    repository.stage(repository.make({ email: "late@example.test" }));
}

/** Waits, at most `timeoutMs`, until `handle` has settled; fails naming the handle's connection if it never does. */
async function waitUntilSettled(handle: ManualDatabaseTransaction, timeoutMs: number = 2_000): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (handle.isSettled === false)
    {
        if (performance.now() > deadline)
        {
            throw new Error(`The manual transaction on '${handle.connectionName}' never settled within ${timeoutMs}ms.`);
        }

        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

/** A fake database holding one ticket, its agent and one wallet with one card, bound under a capturing logger. */
function bindTicketDesk(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const bound = bindDatabaseCapturingLogs();

    bound.database
        .hold("agents", [{ id: 7, name: "Ada" }])
        .hold("tickets", [{ id: 1, code: "PRN-1", subject: "Printer", agent_id: 7, version: 1, deleted_at: null }])
        .hold("wallets", [{ id: 1, owner: "Ada" }])
        .hold("wallet_cards", [{ id: 11, wallet_id: 1, label: "Visa" }]);

    return bound;
}

/** The contexts of the request-end warnings about tracked objects changed but never staged. */
async function unstagedChangeReports(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await flushTestLogger();

    return transport.records()
        .map((record) => record.context)
        .filter((context) => context !== undefined && "changedObjectCount" in context);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("out-of-band work through container.runInScope() ends its scope with the work's outcome", () => {
    test("staged writes the work never committed are reported when it completes, by table, with no values", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();

        await createTestServiceContainer().runInScope(() =>
        {
            stageNewAccount();
        });

        expect(await stagedButUncommittedReports(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { accounts: 1 } }]);
        expect(JSON.stringify(transport.records().map((record) => [record.message, record.context]))).not.toContain("late@example.test");
        expect(database.writeStatements()).toEqual([]);
    });

    test("work that commits what it staged writes it, and nothing is reported", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();

        await createTestServiceContainer().runInScope(async () =>
        {
            stageNewAccount();
            await database.engine.commit();
        });

        expect(database.writeStatements().length).toBe(1);
        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });

    test("a callback queued inside transactional() after its last commit never runs: the transaction's COMMIT drops it and reports it, so the scope's end has nothing left to report", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();
        const ranCallbacks: string[] = [];

        await createTestServiceContainer().runInScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                stageNewAccount();
                await database.engine.commit();

                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued after the last commit");
                });
            });
        });
        await flushTestLogger();

        expect(database.writeStatements().length).toBe(1);
        expect(ranCallbacks).toEqual([]);
        expect(transport.records().filter((record) => "droppedCallbackCount" in (record.context ?? {})).map((record) => record.context)).toEqual([
            { connection: "primary", droppedCallbackCount: 1 },
        ]);
        expect(await waitingCallbackReports(transport)).toEqual([]);
    });

    test("a callback a commit follows runs once, and nothing is reported", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();
        const ranCallbacks: string[] = [];

        await createTestServiceContainer().runInScope(async () =>
        {
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("followed by a commit");
            });
            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual(["followed by a commit"]);
        expect(await waitingCallbackReports(transport)).toEqual([]);
    });

    test("work that throws ends its scope failed, so its uncommitted writes are not reported as forgotten", async () => {
        const { transport } = bindDatabaseCapturingLogs();
        const failure = new Error("The scheduled task failed.");

        const rejection = await createTestServiceContainer().runInScope(() =>
        {
            stageNewAccount();

            throw failure;
        }).catch((runFailure: unknown) => runFailure);

        expect(rejection).toBe(failure);
        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });

    test("a manual transaction the work leaves open is rolled back when the work ends", async () => {
        bindDatabaseCapturingLogs();

        const leakedHandle = await createTestServiceContainer().runInScope(async () => await db().beginTransaction());

        await waitUntilSettled(leakedHandle);

        expect(leakedHandle.isSettled).toBe(true);
    });
});

describe("a frame opened by hand reaches the scope's end only when its store is disposed", () => {
    test("staged writes in a frame whose store is never disposed are never reported", async () => {
        const { transport } = bindDatabaseCapturingLogs();

        await RequestScope.run(
            {
                requestScopedInstanceStore: new RequestScopedInstanceStore(),
                channel: RequestScopeChannel.OUT_OF_BAND,
                channelContext: {},
                parentFrame: null,
            },
            () =>
            {
                stageNewAccount();
            }
        );

        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });
});

describe("unstage() takes back what stage() did, through the repository, the engine, the scope's state and its staged set", () => {
    test("a loaded row changed, staged and unstaged is not written by the next commit, stays the object the request holds, and is reported at the scope's end as changed but never staged", async () => {
        const { database, transport } = bindTicketDesk();
        const repository = new TicketRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const ticket = await repository.findOrFail(1);

            ticket.subject = "Printer, jammed";
            repository.stage(ticket);
            repository.unstage(ticket);
            await database.engine.commit();

            const statementsBeforeRead = database.statements().length;

            expect(await repository.find(1)).toBe(ticket);
            expect(database.statements().length).toBe(statementsBeforeRead);
        });

        expect(database.writeStatements()).toEqual([]);
        expect(await stagedButUncommittedReports(transport)).toEqual([]);
        expect(await unstagedChangeReports(transport)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { tickets: 1 } }]);
    });

    test("a new row staged and unstaged is not inserted, and staging it again inserts it once", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const ticket = repository.make({ code: "SCN-1", subject: "Scanner", agentId: 7 });

            repository.stage(ticket);
            repository.unstage(ticket);
            await database.engine.commit();

            expect(database.writeStatements()).toEqual([]);

            repository.stage(ticket);
            await database.engine.commit();
        });

        expect(database.writeStatements().filter((statementText) => statementText.startsWith("insert"))).toHaveLength(1);
    });

    test("an aggregate staged and unstaged is not written, and stays the object the request holds", async () => {
        const { database } = bindTicketDesk();
        const repository = new WalletRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const wallet = await repository.findOrFail(1);

            wallet.handOver("Grace");
            repository.stage(wallet);
            repository.unstage(wallet);
            await database.engine.commit();

            expect(await repository.find(1)).toBe(wallet);
        });

        expect(database.writeStatements()).toEqual([]);
    });
});

describe("discard() and clear() within a scope, through the gateway the base classes use", () => {
    test("clear() with a write staged is refused and drops nothing; discard() drops the write and leaves the object tracked with its change; clear() then drops it from the identity map", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const ticket = await repository.findOrFail(1);

            ticket.subject = "Printer, jammed";
            repository.stage(ticket);

            const refusal = FailureCapture.thrown(() => UnitOfWorkGateway.clear(), StagedWritesPendingError);

            expect(refusal.stagedWriteCount).toBe(1);

            UnitOfWorkGateway.discard();
            await database.engine.commit();

            expect(database.writeStatements()).toEqual([]);

            const statementsBeforeRead = database.statements().length;

            expect(await repository.find(1)).toBe(ticket);
            expect(ticket.subject).toBe("Printer, jammed");
            expect(database.statements().length).toBe(statementsBeforeRead);

            UnitOfWorkGateway.clear();

            expect(await repository.find(1)).not.toBe(ticket);
        });
    });

    test("an object kept across clear() keeps its record: its version can still be read, and changed and staged again it commits as an UPDATE", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const keptTicket = await repository.findOrFail(1);

            UnitOfWorkGateway.clear();

            expect(database.engine.isTracked(keptTicket)).toBe(true);
            expect(repository.versionOf(keptTicket)).toBe("1");

            keptTicket.subject = "Printer, cleared and kept";
            repository.stage(keptTicket);
            await UnitOfWorkGateway.commit();
        });

        // The version the ticket was loaded with is still the one the
        // UPDATE requires.
        expect(database.writeStatements()).toEqual([
            'update "tickets" set "subject" = $1, "version" = "tickets"."version" + $2 where "tickets"."id" = $3 and "tickets"."version" = $4',
        ]);
        expect(database.statements().at(-1)?.parameters).toEqual(["Printer, cleared and kept", 1, 1, 1]);
    });

    test("clear() leaves the callbacks waiting for the next commit, which runs them once", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const callbackRuns: string[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            await repository.findOrFail(1);

            UnitOfWorkGateway.afterCommit(() =>
            {
                callbackRuns.push("after the next commit");
            });
            UnitOfWorkGateway.clear();

            expect(callbackRuns).toEqual([]);

            await UnitOfWorkGateway.commit();
            await UnitOfWorkGateway.commit();
        });

        expect(callbackRuns).toEqual(["after the next commit"]);
        expect(database.writeStatements()).toEqual([]);
    });
});

describe("outside any request scope, with the unit of work bound", () => {
    test.each(EVERY_OPERATION_CALL)("%s does what it is stated to do without a scope: refused, nothing, or run", async (operation, operationCall) => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        // Read outside any scope, so no unit of work holds a record of it.
        const ticket = await repository.findOrFail(1);
        const statementsBefore = database.statements().length;
        const outcome = FRAMELESS_OUTCOMES[operation];

        expect(RequestScope.currentFrame()).toBeNull();

        if (outcome === "refused")
        {
            const refusal = await FailureCapture.rejection(async () => await operationCall(repository, ticket), UnitOfWorkUnavailableError);

            expect([refusal.reason, refusal.operation]).toEqual(["no-scope", operation]);
            expect(database.statements().length).toBe(statementsBefore);
        }
        else if (outcome === "does nothing")
        {
            await operationCall(repository, ticket);

            expect(database.statements().length).toBe(statementsBefore);
        }
        else
        {
            await operationCall(repository, ticket);

            expect(database.statements().length).toBeGreaterThan(statementsBefore);
        }
    });

    test("a read hands back untracked objects: one row read twice is two objects, neither of which the unit of work holds a record of", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();

        const firstRead = await repository.findOrFail(1);
        const secondRead = await repository.findOrFail(1);

        expect(secondRead).not.toBe(firstRead);
        expect(database.engine.isTracked(firstRead)).toBe(false);
        expect(database.engine.isTracked(secondRead)).toBe(false);
    });

    test("the engine's own commit(), discard() and clear() do nothing, as the gateway's do", async () => {
        const { database } = bindTicketDesk();

        await database.engine.commit();
        database.engine.discard();
        database.engine.clear();

        expect(database.statements()).toEqual([]);
    });

    test("transactional() runs its transaction, a commit() inside it writes nothing, and staging inside it is refused", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const ticket = await repository.findOrFail(1);
        const statementsBefore = database.statements().length;

        const result = await database.engine.transactional(async () =>
        {
            const refusal = FailureCapture.thrown(() => repository.stage(ticket), UnitOfWorkUnavailableError);

            expect(refusal.reason).toBe("no-scope");

            await database.engine.commit();

            return "done";
        });

        expect(result).toBe("done");
        expect(database.statements().slice(statementsBefore).map((statement) => statement.text)).toEqual(["begin", "commit"]);
    });
});

describe("after the scope a call belongs to has ended", () => {
    test.each(EVERY_OPERATION_CALL)("%s is refused as scope-ended, naming itself, before it sends anything", async (operation, operationCall) => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const endedStore = new RequestScopedInstanceStore();
        const ticket = await runInTestRequestScope(async () => await repository.findOrFail(1), { store: endedStore });

        endedStore.dispose({ outcome: "completed" });

        const statementsBefore = database.statements().length;
        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await operationCall(repository, ticket), UnitOfWorkUnavailableError),
            { store: endedStore }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", operation]);
        expect(database.statements().length).toBe(statementsBefore);
    });

    test("chunk() with a callback is refused as its batches are, before it reads one", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const endedStore = new RequestScopedInstanceStore();
        const batchesSeen: unknown[] = [];

        endedStore.dispose({ outcome: "completed" });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await repository.query().chunk(10, (batch) =>
            {
                batchesSeen.push(batch);
            }), UnitOfWorkUnavailableError),
            { store: endedStore }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "chunk()"]);
        expect(batchesSeen).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("a read whose scope ends while its statement runs is refused once its rows are back", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const store = new RequestScopedInstanceStore();

        database.whileAnsweringNextStatementContaining('from "tickets"', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await repository.findMany([1]), UnitOfWorkUnavailableError),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "findMany()"]);
        expect(database.statements().filter((statement) => statement.text.includes('from "tickets"'))).toHaveLength(1);
    });

    test("an aggregate read whose scope ends while its parts are read is refused once they are back, so nothing is tracked into the ended scope", async () => {
        const { database } = bindTicketDesk();
        const repository = new WalletRepository();
        const store = new RequestScopedInstanceStore();

        database.whileAnsweringNextStatementContaining('from "wallet_cards"', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await repository.findOrFail(1), UnitOfWorkUnavailableError),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "findOrFail()"]);
    });

    test("a load() whose scope ends while its relation's statement runs is refused once those rows are back, and attaches nothing", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const store = new RequestScopedInstanceStore();

        const refusal = await runInTestRequestScope(async () =>
        {
            const ticket = await repository.findOrFail(1);

            database.whileAnsweringNextStatementContaining('from "agents"', () =>
            {
                store.dispose({ outcome: "completed" });
            });

            const loadRefusal = await FailureCapture.rejection(async () => await repository.load(ticket, repository.relations.agent), UnitOfWorkUnavailableError);

            // The ticket belongs to the scope that just ended, so it answers
            // nothing now — not even whether a relation was attached, which
            // the refusal above, made before any attaching, rules out.
            expect(FailureCapture.thrown(() => Object.hasOwn(ticket, "agent"), RequestOwnedObjectError).reason).toBe("request-ended");

            return loadRefusal;
        }, { store: store });

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "load()"]);
        expect(database.statements().filter((statement) => statement.text.includes('from "agents"'))).toHaveLength(1);
    });

    test("a read loading a relation with with(), whose scope ends while the relation's statement runs, is refused once those rows are back, naming the read", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const store = new RequestScopedInstanceStore();

        database.whileAnsweringNextStatementContaining('from "agents"', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await repository.with(repository.relations.agent).findOrFail(1), UnitOfWorkUnavailableError),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "findOrFail()"]);
    });

    test.each([
        ["its generator form", async (repository: TicketRepository, handOut: (batch: readonly TicketRow[]) => void): Promise<void> =>
        {
            for await (const batch of repository.query().chunk(1))
            {
                handOut(batch);
            }
        }],
        ["its callback form", async (repository: TicketRepository, handOut: (batch: readonly TicketRow[]) => void): Promise<void> =>
        {
            await repository.query().chunk(1, (batch) =>
            {
                handOut(batch);
            });
        }],
    ] as const)("a chunk() walk, in %s, whose scope ends while a later batch is read is refused at that batch, after handing out the ones before it", async (_, walk) => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const store = new RequestScopedInstanceStore();
        const batchesHandedOut: (readonly number[])[] = [];

        database.hold("tickets", [{ id: 2, code: "PRN-2", subject: "Toner", agent_id: 7, version: 1, deleted_at: null }]);
        // The second batch's statement is the first to read past a bound key.
        database.whileAnsweringNextStatementContaining('"tickets"."id" > $', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await walk(repository, (batch) =>
            {
                batchesHandedOut.push(batch.map((ticket) => ticket.id));
            }), UnitOfWorkUnavailableError),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "chunk()"]);
        expect(batchesHandedOut).toEqual([[1]]);
    });

    test("an upsert whose scope ends while its statement runs has written its row by then, and is refused once the row is back", async () => {
        const { database } = bindTicketDesk();
        const repository = new TicketRepository();
        const store = new RequestScopedInstanceStore();

        database.whileAnsweringNextStatementContaining('insert into "tickets"', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(
                async () => await repository.firstOrCreate({ code: "SCN-1" }, { subject: "Scanner", agentId: 7 }),
                UnitOfWorkUnavailableError
            ),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "firstOrCreate()"]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("code"))).toEqual(["SCN-1"]);
    });
});
