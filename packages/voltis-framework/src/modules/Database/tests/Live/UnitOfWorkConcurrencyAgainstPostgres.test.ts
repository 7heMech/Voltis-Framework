import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendWaitingOnLock } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The unit of work under concurrency, on the keys most applications use
 * — a bigint identity and a uuid — against a real server: requests
 * racing over one row, transactions that deadlock or fail to serialise
 * and are retried, rollbacks after a commit inside them, callbacks that
 * commit again, the query builder beside the ORM, more transactions
 * than the pool has connections. Each case orders its concurrent work
 * with latches and waits on the server's own view of a blocked
 * statement, so it runs the same way every time, and a statement
 * timeout ends anything that would otherwise hang, so a regression
 * fails here rather than stalling the run.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "uow_concurrency" });

const accounts = table("accounts", { id: idPrimaryKey(), email: text().unique(), name: text() });
const versionedAccounts = table("versioned_accounts", { id: idPrimaryKey(), name: text(), version: integer().default(1) }, { versionColumn: true });
const documents = table("documents", { id: uuidPrimaryKey(), title: text() });
const documentNotes = table("document_notes", {
    id: uuidPrimaryKey(),
    documentId: uuid().references((): ReferencedColumn => documents.id),
    body: text(),
});

class EmailTakenError extends Error
{
    public static readonly displayName: string = "EmailTakenError";

    public constructor()
    {
        super("That email address belongs to another account.");
        this.name = "EmailTakenError";
    }
}

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
    protected override readonly duplicates = [duplicateOf(accounts.email, () => new EmailTakenError())];
}

class VersionedAccountRepository extends TableRepository<typeof versionedAccounts>
{
    protected readonly table = versionedAccounts;
}

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;
    public readonly relations = relations(documents, { notes: hasMany(documentNotes, documentNotes.documentId) });
}

class DocumentNoteRepository extends TableRepository<typeof documentNotes>
{
    protected readonly table = documentNotes;
}

const boundUnitsOfWork: LiveUnitOfWork[] = [];

/** A unit of work whose statements time out, so a case that would hang fails instead. */
function bindUnitOfWork(applicationName: string, connectionOverrides: Record<string, unknown> = {}): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, {
        applicationName: applicationName,
        withEncryption: false,
        connectionOverrides: { statementTimeoutMs: 4_000, ...connectionOverrides },
    });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

async function seedAccounts(count: number): Promise<void>
{
    for (let index = 1; index <= count; index += 1)
    {
        await harness.adminExecute("insert into accounts (email, name) values ($1, $2)", [`account${index}@example.test`, `Account ${index}`]);
    }
}

async function storedAccounts(): Promise<readonly { readonly id: number; readonly email: string; readonly name: string }[]>
{
    return (await harness.adminExecute("select id, email, name from accounts order by id")).rows.map((row) => ({
        id: Number(row["id"]),
        email: String(row["email"]),
        name: String(row["name"]),
    }));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table accounts (id bigint generated always as identity primary key, email text not null unique, name text not null);
        create table versioned_accounts (id bigint generated always as identity primary key, name text not null, version integer not null default 1);
        create table documents (id uuid primary key default uuidv7(), title text not null);
        create table document_notes (id uuid primary key default uuidv7(), document_id uuid not null references documents (id), body text not null);
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw("truncate document_notes, documents, accounts, versioned_accounts restart identity");
});

afterEach(async () => {
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("requests racing over one row", () => {
    liveTest("each request writes only the columns it changed, so two requests editing different columns of one row both stand", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-columns");
        const repository = new AccountRepository();
        const firstLoaded = Promise.withResolvers<void>();
        const secondLoaded = Promise.withResolvers<void>();
        const firstCommitted = Promise.withResolvers<void>();

        await seedAccounts(1);

        await Promise.all([
            unitOfWork.inRequest(async () =>
            {
                const account = await repository.findOrFail(1);

                firstLoaded.resolve();
                await secondLoaded.promise;
                account.name = "Renamed by the first request";
                repository.stage(account);
                await unitOfWork.engine.commit();
                firstCommitted.resolve();
            }),
            unitOfWork.inRequest(async () =>
            {
                const account = await repository.findOrFail(1);

                secondLoaded.resolve();
                await firstLoaded.promise;
                await firstCommitted.promise;
                account.email = "moved@example.test";
                repository.stage(account);
                await unitOfWork.engine.commit();
            }),
        ]);

        expect(await storedAccounts()).toEqual([{ id: 1, email: "moved@example.test", name: "Renamed by the first request" }]);
    }, 15_000);

    liveTest("on a versioned row, of two requests committing one change at once one stands, the other fails as stale and succeeds once it reads the row again", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-versions");
        const repository = new VersionedAccountRepository();
        const bothLoaded = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;

        await harness.adminExecuteRaw("insert into versioned_accounts (name) values ('Ann')");

        const editInRequest = async (requestNumber: 0 | 1): Promise<"stood" | "stale, then retried"> => await unitOfWork.inRequest(async () =>
        {
            const account = await repository.findOrFail(1);

            bothLoaded[requestNumber].resolve();
            await Promise.all(bothLoaded.map((loaded) => loaded.promise));
            account.name = `Renamed by request ${requestNumber}`;
            repository.stage(account);

            const commitFailure: unknown = await unitOfWork.engine.commit().then(() => null, (failure: unknown) => failure);

            if (commitFailure === null)
            {
                return "stood";
            }

            expect(commitFailure).toBeInstanceOf(StaleEntityError);
            expect((commitFailure as StaleEntityError).versionChecked).toBe(true);

            // The stale write is still staged: drop it, let go of the stale
            // object, and read the row as it now stands.
            unitOfWork.engine.discard();
            unitOfWork.engine.clear();

            const current = await repository.findOrFail(1);

            current.name = `${current.name}, then by request ${requestNumber}`;
            repository.stage(current);
            await unitOfWork.engine.commit();

            return "stale, then retried";
        });

        const outcomes = await Promise.all([editInRequest(0), editInRequest(1)]);

        expect([...outcomes].sort()).toEqual(["stale, then retried", "stood"]);

        const winner = outcomes.indexOf("stood");
        const loser = outcomes.indexOf("stale, then retried");

        expect((await harness.adminExecute("select name, version from versioned_accounts")).rows).toEqual([
            { name: `Renamed by request ${winner}, then by request ${loser}`, version: 3 },
        ]);
    }, 15_000);

    liveTest("two requests inserting one unique value at once: one stands, the other meets the repository's own error, and its unit of work goes on", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-unique");
        const repository = new AccountRepository();

        const insertInRequest = async (name: string): Promise<"stood" | "taken, then another"> => await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ email: "same@example.test", name: name }));

            const commitFailure: unknown = await unitOfWork.engine.commit().then(() => null, (failure: unknown) => failure);

            if (commitFailure === null)
            {
                return "stood";
            }

            expect(commitFailure).toBeInstanceOf(EmailTakenError);
            unitOfWork.engine.discard();
            repository.stage(repository.make({ email: `${name.toLowerCase()}@example.test`, name: name }));
            await unitOfWork.engine.commit();

            return "taken, then another";
        });

        const outcomes = await Promise.all([insertInRequest("First"), insertInRequest("Second")]);

        expect([...outcomes].sort()).toEqual(["stood", "taken, then another"]);
        expect((await storedAccounts()).map((account) => account.email).sort()).toEqual([
            outcomes[0] === "stood" ? "same@example.test" : "first@example.test",
            outcomes[1] === "stood" ? "same@example.test" : "second@example.test",
        ].sort());
    }, 15_000);
});

describe("transactions a server failure ends, retried", () => {
    liveTest("of two sibling transactions that deadlock, the one Postgres ends is retried from fresh objects, its callback runs once, and nothing is written twice", async () => {
        const applicationName = "voltis-live-concurrent-deadlock-retry";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new AccountRepository();
        const callbacksRun: string[] = [];
        const attempts = { first: 0, second: 0 };

        await seedAccounts(2);

        await unitOfWork.inRequest(async () =>
        {
            const firstHoldsOne = Promise.withResolvers<void>();
            const secondHoldsTwo = Promise.withResolvers<void>();
            const firstWaitsOnTwo = Promise.withResolvers<void>();
            const rename = async (id: number, name: string): Promise<void> =>
            {
                const account = await repository.findOrFail(id);

                account.name = name;
                repository.stage(account);
                await unitOfWork.engine.commit();
            };

            const first = unitOfWork.engine.transactional(async () =>
            {
                attempts.first += 1;
                unitOfWork.engine.afterCommit(() =>
                {
                    callbacksRun.push("first");
                });
                await rename(1, `one by first, attempt ${attempts.first}`);

                if (attempts.first === 1)
                {
                    firstHoldsOne.resolve();
                    await secondHoldsTwo.promise;
                }

                await rename(2, `two by first, attempt ${attempts.first}`);
            }, { retries: 1 });
            const second = unitOfWork.engine.transactional(async () =>
            {
                attempts.second += 1;
                unitOfWork.engine.afterCommit(() =>
                {
                    callbacksRun.push("second");
                });

                if (attempts.second === 1)
                {
                    await firstHoldsOne.promise;
                }

                await rename(2, `two by second, attempt ${attempts.second}`);

                if (attempts.second === 1)
                {
                    secondHoldsTwo.resolve();
                    await firstWaitsOnTwo.promise;
                }

                await rename(1, `one by second, attempt ${attempts.second}`);
            }, { retries: 1 });

            await secondHoldsTwo.promise;
            await backendWaitingOnLock(harness, applicationName);
            firstWaitsOnTwo.resolve();

            await Promise.all([first, second]);
        });

        // Exactly one transaction ran twice: the one Postgres ended. Its
        // retry ran after the other committed, so its writes stand.
        expect([attempts.first, attempts.second].sort()).toEqual([1, 2]);
        expect([...callbacksRun].sort()).toEqual(["first", "second"]);

        const retried = attempts.first === 2 ? "first" : "second";

        expect((await storedAccounts()).map((account) => account.name)).toEqual([`one by ${retried}, attempt 2`, `two by ${retried}, attempt 2`]);
    }, 15_000);

    liveTest("a serialisable transaction that fails to serialise is retried, and an object it first loaded is read afresh on the retry", async () => {
        const applicationName = "voltis-live-concurrent-serialisation";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new AccountRepository();
        const objectsLoadedBySecond: object[] = [];
        let secondAttempts = 0;
        let secondFailure: unknown = null;

        await seedAccounts(2);

        await unitOfWork.inRequest(async () =>
        {
            const firstWroteOne = Promise.withResolvers<void>();
            const secondWaitsOnOne = Promise.withResolvers<void>();

            const first = unitOfWork.engine.transactional(async () =>
            {
                const account = await repository.findOrFail(1);

                account.name = "one by first";
                repository.stage(account);
                await unitOfWork.engine.commit();
                firstWroteOne.resolve();
                await secondWaitsOnOne.promise;
            }, { isolation: IsolationLevel.Serializable });
            const second = unitOfWork.engine.transactional(async () =>
            {
                secondAttempts += 1;
                await firstWroteOne.promise;

                const other = await repository.findOrFail(2);

                objectsLoadedBySecond.push(other);

                const account = await repository.findOrFail(1);

                account.name = `one by second, attempt ${secondAttempts}`;
                repository.stage(account);

                try
                {
                    await unitOfWork.engine.commit();
                }
                catch (commitFailure)
                {
                    secondFailure = commitFailure;
                    throw commitFailure;
                }
            }, { isolation: IsolationLevel.Serializable, retries: 1 });

            await firstWroteOne.promise;
            await backendWaitingOnLock(harness, applicationName);
            secondWaitsOnOne.resolve();

            await Promise.all([first, second]);
        });

        expect(secondFailure).toBeInstanceOf(SerializationFailureError);
        expect(secondAttempts).toBe(2);
        expect(objectsLoadedBySecond).toHaveLength(2);
        expect(objectsLoadedBySecond[1]).not.toBe(objectsLoadedBySecond[0]);
        expect((await storedAccounts())[0]?.name).toBe("one by second, attempt 2");
    }, 15_000);

    liveTest("without retries, a deadlock's victim fails with DeadlockDetectedError and the other transaction's writes stand", async () => {
        const applicationName = "voltis-live-concurrent-deadlock";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new AccountRepository();

        await seedAccounts(2);

        const outcomes = await unitOfWork.inRequest(async () =>
        {
            const firstHoldsOne = Promise.withResolvers<void>();
            const secondHoldsTwo = Promise.withResolvers<void>();
            const firstWaitsOnTwo = Promise.withResolvers<void>();
            const rename = async (id: number, name: string): Promise<void> =>
            {
                const account = await repository.findOrFail(id);

                account.name = name;
                repository.stage(account);
                await unitOfWork.engine.commit();
            };

            const first = unitOfWork.engine.transactional(async () =>
            {
                await rename(1, "one by first");
                firstHoldsOne.resolve();
                await secondHoldsTwo.promise;
                await rename(2, "two by first");
            });
            const second = unitOfWork.engine.transactional(async () =>
            {
                await firstHoldsOne.promise;
                await rename(2, "two by second");
                secondHoldsTwo.resolve();
                await firstWaitsOnTwo.promise;
                await rename(1, "one by second");
            });

            await secondHoldsTwo.promise;
            await backendWaitingOnLock(harness, applicationName);
            firstWaitsOnTwo.resolve();

            return await Promise.allSettled([first, second]);
        });

        const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
        const winner = outcomes[0]?.status === "fulfilled" ? "first" : "second";

        expect(rejected).toHaveLength(1);
        expect(rejected[0]?.reason).toBeInstanceOf(DeadlockDetectedError);
        expect((await storedAccounts()).map((account) => account.name)).toEqual([`one by ${winner}`, `two by ${winner}`]);
    }, 15_000);
});

describe("rollbacks and callbacks", () => {
    liveTest("after a transaction rolls back a commit made inside it, a commit outside writes nothing, and the object staged again writes its edit", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-rollback");
        const repository = new AccountRepository();
        const abandon = new Error("the work fails after its commit");

        await seedAccounts(1);

        await unitOfWork.inRequest(async () =>
        {
            const account = await repository.findOrFail(1);

            const failure = await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                account.name = "renamed inside";
                repository.stage(account);
                await unitOfWork.engine.commit();
                throw abandon;
            }), Error);

            expect(failure).toBe(abandon);

            // The rollback dropped the staged write and undid what the
            // commit applied, so the edit is the object's own again.
            await unitOfWork.engine.commit();
            expect((await storedAccounts())[0]?.name).toBe("Account 1");

            repository.stage(account);
            await unitOfWork.engine.commit();
        });

        expect((await storedAccounts())[0]?.name).toBe("renamed inside");
    }, 15_000);

    liveTest("a callback that commits again, in requests running side by side, writes both commits of each", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-callbacks");
        const repository = new AccountRepository();

        await seedAccounts(4);

        const renameThenFollow = async (id: number, followId: number): Promise<void> => await unitOfWork.inRequest(async () =>
        {
            const account = await repository.findOrFail(id);

            account.name = `Account ${id} renamed`;
            repository.stage(account);
            unitOfWork.engine.afterCommit(async () =>
            {
                const followed = await repository.findOrFail(followId);

                followed.name = `Account ${followId} followed`;
                repository.stage(followed);
                await unitOfWork.engine.commit();
            });
            await unitOfWork.engine.commit();
        });

        await Promise.all([renameThenFollow(1, 2), renameThenFollow(3, 4)]);

        expect((await storedAccounts()).map((account) => account.name)).toEqual([
            "Account 1 renamed",
            "Account 2 followed",
            "Account 3 renamed",
            "Account 4 followed",
        ]);
    }, 15_000);

    liveTest("one request's rolled-back transaction leaves another request's commit on the same row standing", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-isolation");
        const repository = new AccountRepository();
        const bothLoaded = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;

        await seedAccounts(1);

        await Promise.all([
            unitOfWork.inRequest(async () =>
            {
                const account = await repository.findOrFail(1);

                bothLoaded[0].resolve();
                await bothLoaded[1].promise;
                await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
                {
                    account.name = "rolled back";
                    repository.stage(account);
                    await unitOfWork.engine.commit();
                    throw new Error("the transaction rolls back");
                }), Error);
            }),
            unitOfWork.inRequest(async () =>
            {
                const account = await repository.findOrFail(1);

                bothLoaded[1].resolve();
                await bothLoaded[0].promise;
                account.email = "kept@example.test";
                repository.stage(account);
                await unitOfWork.engine.commit();
            }),
        ]);

        expect(await storedAccounts()).toEqual([{ id: 1, email: "kept@example.test", name: "Account 1" }]);
    }, 15_000);
});

describe("the ORM beside the query builder, and beside the pool's limit", () => {
    liveTest("a builder write leaves a held object as it was: a versioned save is refused as stale, and an unversioned one writes only its own columns", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-builder");
        const repository = new AccountRepository();
        const versionedRepository = new VersionedAccountRepository();

        await seedAccounts(1);
        await harness.adminExecuteRaw("insert into versioned_accounts (name) values ('Ann')");

        await unitOfWork.inRequest(async () =>
        {
            const account = await repository.findOrFail(1);
            const versioned = await versionedRepository.findOrFail(1);
            const connection = unitOfWork.connection();

            await connection.update(accounts).set({ email: "builder@example.test" }).where(accounts.id.eq(1)).execute();
            await connection.update(versionedAccounts).set({ name: "by the builder" }).where(versionedAccounts.id.eq(1)).execute();

            account.name = "by the ORM";
            repository.stage(account);
            await unitOfWork.engine.commit();

            versioned.name = "by the ORM";
            versionedRepository.stage(versioned);

            const stale = await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), StaleEntityError);

            expect(stale.versionChecked).toBe(true);
            unitOfWork.engine.discard();
        });

        expect(await storedAccounts()).toEqual([{ id: 1, email: "builder@example.test", name: "by the ORM" }]);
        expect((await harness.adminExecute("select name, version from versioned_accounts")).rows).toEqual([{ name: "by the builder", version: 2 }]);
    }, 15_000);

    liveTest("more sibling transactions than the pool has connections each wait for one and commit, so commit turns and pool waits never hold each other up", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-pool", { pool: { max: 2 } });
        const repository = new AccountRepository();

        await seedAccounts(5);

        await unitOfWork.inRequest(async () =>
        {
            const accountsHeld = await repository.findMany([1, 2, 3, 4, 5]);

            await Promise.all(accountsHeld.map(async (account) => await unitOfWork.engine.transactional(async () =>
            {
                account.name = `${account.name} committed`;
                repository.stage(account);
                await unitOfWork.engine.commit();
            })));
        });

        expect((await storedAccounts()).map((account) => account.name)).toEqual([1, 2, 3, 4, 5].map((id) => `Account ${id} committed`));
    }, 15_000);

    liveTest("uuid keys the application fills, inserted by requests side by side with rows that reference them, load back attached to their own rows", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-concurrent-uuid");
        const repository = new DocumentRepository();
        const noteRepository = new DocumentNoteRepository();

        const createDocument = async (title: string): Promise<void> => await unitOfWork.inRequest(async () =>
        {
            await unitOfWork.engine.transactional(async () =>
            {
                const document = repository.make({ title: title });

                repository.stage(document);
                noteRepository.stage(noteRepository.make({ documentId: document.id, body: `${title}, first note` }));
                noteRepository.stage(noteRepository.make({ documentId: document.id, body: `${title}, second note` }));
                await unitOfWork.engine.commit();
            });
        });

        await Promise.all([createDocument("Alpha"), createDocument("Beta"), createDocument("Gamma")]);

        const loaded = await unitOfWork.inRequest(async () =>
            (await repository.query().with(repository.relations.notes).orderBy(documents.title.asc()).get()).map((document) => ({
                title: document.title,
                notes: document.notes.map((note) => note.body).sort(),
            }))
        );

        expect(loaded).toEqual(["Alpha", "Beta", "Gamma"].map((title) => ({ title: title, notes: [`${title}, first note`, `${title}, second note`] })));
    }, 15_000);
});
