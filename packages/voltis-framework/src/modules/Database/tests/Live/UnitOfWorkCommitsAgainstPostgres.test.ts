import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendStates, waitForValue } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import type { GeneratedExpression } from "@voltis/modules/Database/Schema/Types/GeneratedExpression";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { BackendState } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * The unit of work's commits against a real PostgreSQL server: the
 * write order holding real foreign keys, a cycle broken by a deferrable
 * one, an INSERT's real RETURNING, the server's own refusals translated,
 * a connection lost before a COMMIT is sent — by the commit's own
 * transaction and by a flush inside one — a rolled-back transaction
 * putting back what its flushes applied, and a read beside a flush
 * waiting for it.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "uow_commits" });

const authors = table("voltis_live_commit_authors", { id: integer().primaryKey(), name: text() });
const books = table("voltis_live_commit_books", {
    id: integer().primaryKey(),
    authorId: integer().references((): ReferencedColumn => authors.id),
    title: text(),
});
const hens = table("voltis_live_commit_hens", {
    id: integer().primaryKey(),
    firstEggId: integer().references((): ReferencedColumn => eggs.id, { deferrable: ConstraintDeferrability.InitiallyDeferred }).nullable(),
});
const eggs = table("voltis_live_commit_eggs", { id: integer().primaryKey(), henId: integer().references((): ReferencedColumn => hens.id) });
const labels = table("voltis_live_commit_labels", {
    id: integer().primaryKey(),
    label: text(),
    slug: text().generatedAs((): GeneratedExpression<string> => labels.label.lower(), { stored: true }),
});
const members = table("voltis_live_commit_members", { id: idPrimaryKey(), email: text().unique() });
const codes = table("voltis_live_commit_codes", { code: text().primaryKey(), label: text() });
const tallies = table("voltis_live_commit_tallies", { id: serial().primaryKey(), label: text() });

class EmailTakenError extends Error
{
    public static readonly displayName: string = "EmailTakenError";

    public constructor(options?: { cause?: unknown })
    {
        super("That email address belongs to another member.", options);
        this.name = "EmailTakenError";
    }
}

class AuthorRepository extends TableRepository<typeof authors>
{
    protected readonly table = authors;
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;
}

class HenRepository extends TableRepository<typeof hens>
{
    protected readonly table = hens;
}

class EggRepository extends TableRepository<typeof eggs>
{
    protected readonly table = eggs;
}

class LabelRepository extends TableRepository<typeof labels>
{
    protected readonly table = labels;
}

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
    protected override readonly duplicates = [duplicateOf(members.email, () => new EmailTakenError())];
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

/** The unique constraint `members` declares over its email, which the DDL creates under the same name. */
function declaredEmailConstraintName(): string
{
    const [emailConstraint] = members.$definition.uniqueConstraints;

    if (emailConstraint === undefined)
    {
        throw new Error("expected 'voltis_live_commit_members' to declare a unique constraint over its email, but it declares none");
    }

    return emailConstraint.name;
}

const TABLE_NAMES = [
    "voltis_live_commit_authors",
    "voltis_live_commit_books",
    "voltis_live_commit_hens",
    "voltis_live_commit_eggs",
    "voltis_live_commit_labels",
    "voltis_live_commit_members",
    "voltis_live_commit_codes",
    "voltis_live_commit_tallies",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const rivalSessions: DriverConnection[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/**
 * A rival session holding `email` in a transaction it has not ended, so
 * an INSERT of the same email waits on it; closed after the case.
 */
async function holdEmailInRival(applicationName: string, email: string): Promise<DriverConnection>
{
    const rival = await harness.openConnection({ applicationName: applicationName });

    rivalSessions.push(rival);
    await rival.execute({ text: "begin", parameters: [] });
    await rival.execute({ text: "insert into voltis_live_commit_members (email) values ($1)", parameters: [email] });

    return rival;
}

/** The application's backend while it waits on a lock, once it does. */
async function backendWaitingOnLock(applicationName: string): Promise<BackendState>
{
    const states = await waitForValue(
        async () => await backendStates(harness, applicationName),
        (backends) => backends.some((backend) => backend.waitEventType === "Lock"),
        `a backend of '${applicationName}' waits on a lock`
    );

    return states.find((backend) => backend.waitEventType === "Lock") as BackendState;
}

/** The members' emails as the server holds them, in order. */
async function storedEmails(): Promise<readonly string[]>
{
    return (await harness.adminExecute("select email from voltis_live_commit_members order by email")).rows.map((row) => String(row["email"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_commit_authors (id integer primary key, name text not null);
        create table voltis_live_commit_books (
            id integer primary key,
            author_id integer not null references voltis_live_commit_authors (id),
            title text not null
        );
        create table voltis_live_commit_hens (id integer primary key, first_egg_id integer);
        create table voltis_live_commit_eggs (id integer primary key, hen_id integer not null references voltis_live_commit_hens (id));
        alter table voltis_live_commit_hens add constraint voltis_live_commit_hens_first_egg_fkey
            foreign key (first_egg_id) references voltis_live_commit_eggs (id) deferrable initially deferred;
        create table voltis_live_commit_labels (id integer primary key, label text not null, slug text generated always as (lower(label)) stored);
        create table voltis_live_commit_members (
            id bigint generated always as identity primary key,
            email text not null,
            constraint ${declaredEmailConstraintName()} unique (email)
        );
        create table voltis_live_commit_codes (code text primary key, label text not null);
        create table voltis_live_commit_tallies (id serial primary key, label text not null);
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate ${TABLE_NAMES.join(", ")} restart identity`);
});

afterEach(async () => {
    for (const rival of rivalSessions.splice(0))
    {
        await rival.close();
    }

    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("the write order against real foreign keys", () => {
    liveTest("a child staged before its parent is inserted after it, and a parent removed before its child is deleted after it, so the real foreign key holds each time", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-order");
        const authorRepository = new AuthorRepository();
        const bookRepository = new BookRepository();

        await unitOfWork.inRequest(async () =>
        {
            bookRepository.stage(bookRepository.make({ id: 1, authorId: 10, title: "First book" }));
            authorRepository.stage(authorRepository.make({ id: 10, name: "Ann" }));
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select author_id, title from voltis_live_commit_books")).rows).toEqual([{ author_id: 10, title: "First book" }]);

        await unitOfWork.inRequest(async () =>
        {
            authorRepository.remove(await authorRepository.findOrFail(10));
            bookRepository.remove(await bookRepository.findOrFail(1));
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute(
            "select (select count(*) from voltis_live_commit_authors) + (select count(*) from voltis_live_commit_books) as remaining"
        )).rows).toEqual([{ remaining: "0" }]);
    });

    liveTest("a cycle broken by a deferrable key: both rows are inserted in one commit, and the deferred key is checked at its COMMIT", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-cycle");
        const henRepository = new HenRepository();
        const eggRepository = new EggRepository();

        await unitOfWork.inRequest(async () =>
        {
            henRepository.stage(henRepository.make({ id: 1, firstEggId: 1 }));
            eggRepository.stage(eggRepository.make({ id: 1, henId: 1 }));
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute(
            "select h.first_egg_id, e.hen_id from voltis_live_commit_hens h join voltis_live_commit_eggs e on e.id = h.first_egg_id"
        )).rows).toEqual([{ first_egg_id: 1, hen_id: 1 }]);
    });
});

describe("an INSERT's RETURNING from the real server", () => {
    liveTest("a batch staged out of key order: each object takes the stored row its own key returned, the generated column included", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-returning");
        const repository = new LabelRepository();

        const slugs = await unitOfWork.inRequest(async () =>
        {
            const madeLabels = [
                repository.make({ id: 30, label: "Thirty" }),
                repository.make({ id: 10, label: "Ten" }),
                repository.make({ id: 20, label: "Twenty" }),
            ];

            for (const madeLabel of madeLabels)
            {
                repository.stage(madeLabel);
            }

            await unitOfWork.engine.commit();

            return madeLabels.map((madeLabel) => [madeLabel.id, repository.persisted(madeLabel).slug]);
        });

        expect(slugs).toEqual([[30, "thirty"], [10, "ten"], [20, "twenty"]]);
    });
});

describe("a write the server refuses", () => {
    liveTest("a unique violation is translated by the constraint name the server reports: the repository's own error, with the server's violation as its cause", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-duplicate");
        const repository = new MemberRepository();

        await harness.adminExecuteRaw("insert into voltis_live_commit_members (email) values ('taken@example.test')");

        const refusal = await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ email: "taken@example.test" }));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), EmailTakenError);
        });

        expect(refusal.cause).toBeInstanceOf(UniqueViolationError);
        expect((refusal.cause as UniqueViolationError).constraintName).toBe(declaredEmailConstraintName());
    });

    liveTest("a new row's key that a stored row holds is refused as a primary-key collision, a serial() key the application assigned included", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-collision");
        const codeRepository = new CodeRepository();
        const tallyRepository = new TallyRepository();

        await harness.adminExecuteRaw(
            "insert into voltis_live_commit_codes (code, label) values ('C-1', 'stored'); "
            + "insert into voltis_live_commit_tallies (label) values ('stored');"
        );

        const refusals = await unitOfWork.inRequest(async () =>
        {
            codeRepository.stage(codeRepository.make({ code: "C-1", label: "made" }));

            const codeRefusal = await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), UntrackedRowError);

            tallyRepository.stage(tallyRepository.make({ id: 1, label: "made" }));

            const tallyRefusal = await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), UntrackedRowError);

            return [codeRefusal.reason, tallyRefusal.reason];
        });

        expect(refusals).toEqual(["primary-key-collision", "primary-key-collision"]);
        expect((await harness.adminExecute("select label from voltis_live_commit_codes union all select label from voltis_live_commit_tallies")).rows)
            .toEqual([{ label: "stored" }, { label: "stored" }]);
    });
});

describe("afterCommit() can write a follow-up row", () => {
    liveTest.each(["one statement", "its own transaction"] as const)("a commit with %s awaits its callback's commit after the original rows are stored", async (shape) => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-follow-up");
        const repository = new MemberRepository();
        const initialEmails = shape === "one statement" ? ["original@example.test"] : ["first@example.test", "second@example.test"];

        await unitOfWork.inRequest(async () =>
        {
            initialEmails.forEach((email) => repository.stage(repository.make({ email: email })));
            unitOfWork.engine.afterCommit(async () =>
            {
                expect(await storedEmails()).toEqual(initialEmails);
                repository.stage(repository.make({ email: "audit@example.test" }));
                await unitOfWork.engine.commit();
            });

            expect(await PromiseSettlement.fulfilledWithin(unitOfWork.engine.commit(), 1_000)).toBe(true);
        });

        expect(await storedEmails()).toEqual(["audit@example.test", ...initialEmails]);
    });
});

describe("callbacks queued while a commit is writing", () => {
    liveTest.each(["one statement", "its own transaction"] as const)("a commit with %s never publishes the callback for a later INSERT that violates a unique constraint", async (shape) => {
        const applicationName = "voltis-live-commit-captured-callbacks";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new MemberRepository();
        const rival = await holdEmailInRival("voltis-live-commit-captured-rival", "contended@example.test");
        const ranCallbacks: string[] = [];

        await harness.adminExecute("insert into voltis_live_commit_members (email) values ('duplicate@example.test')");
        await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ email: "contended@example.test" }));

            if (shape === "its own transaction")
            {
                repository.stage(repository.make({ email: "second@example.test" }));
            }

            unitOfWork.engine.afterCommit(() =>
            {
                ranCallbacks.push("original");
            });

            const firstCommit = unitOfWork.engine.commit();

            await backendWaitingOnLock(applicationName);
            repository.stage(repository.make({ email: "duplicate@example.test" }));
            unitOfWork.engine.afterCommit(() =>
            {
                ranCallbacks.push("later");
            });

            const laterFailure = FailureCapture.rejection(async () => await unitOfWork.engine.commit(), EmailTakenError);

            await rival.execute({ text: "rollback", parameters: [] });
            await firstCommit;
            await laterFailure;

            expect(ranCallbacks).toEqual(["original"]);
        }, { outcome: "failed", reason: "threw" });

        expect(await storedEmails()).toEqual(shape === "one statement"
            ? ["contended@example.test", "duplicate@example.test"]
            : ["contended@example.test", "duplicate@example.test", "second@example.test"]);
    }, 15_000);
});

describe("a connection lost before its COMMIT is sent", () => {
    liveTest("a backend terminated while the commit's last statement waits: nothing is stored or applied, ConnectionLostError surfaces, and the commit tried again writes both rows", async () => {
        const applicationName = "voltis-live-commit-lost";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new MemberRepository();
        const rival = await holdEmailInRival("voltis-live-commit-lost-rival", "held@example.test");

        await unitOfWork.inRequest(async () =>
        {
            const first = repository.make({ email: "first@example.test" });
            const held = repository.make({ email: "held@example.test" });

            repository.stage(first);
            repository.stage(held);

            // Two rows run in the commit's own transaction; the second's
            // INSERT waits on the rival's uncommitted row.
            const commit = unitOfWork.engine.commit();

            await harness.terminateBackend((await backendWaitingOnLock(applicationName)).pid);
            await FailureCapture.rejection(async () => await commit, ConnectionLostError);
            await rival.execute({ text: "rollback", parameters: [] });

            expect(await storedEmails()).toEqual([]);
            expect([Object.hasOwn(first, "id"), Object.hasOwn(held, "id")]).toEqual([false, false]);

            await unitOfWork.engine.commit();
        });

        expect(await storedEmails()).toEqual(["first@example.test", "held@example.test"]);
    }, 15_000);

    liveTest("a flush inside transactional() whose connection is lost before the COMMIT: the transaction rolls back, undoing what the flush applied, so the row is new again", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-lost-flush");
        const repository = new MemberRepository();

        await unitOfWork.inRequest(async () =>
        {
            const member = repository.make({ email: "flushed@example.test" });

            await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                repository.stage(member);
                await unitOfWork.engine.commit();

                expect(typeof repository.persisted(member).id).toBe("number");

                await harness.terminateBackend(await db().scalar<number>("select pg_backend_pid()"));
                await db().select("select 1 as probe");
            }), ConnectionLostError);

            expect(Object.hasOwn(member, "id")).toBe(false);
            expect(await storedEmails()).toEqual([]);

            repository.stage(member);
            await unitOfWork.engine.commit();
        });

        expect(await storedEmails()).toEqual(["flushed@example.test"]);
    }, 15_000);
});

describe("a transactional() that rolls back", () => {
    liveTest("it restores what its flushes applied, a new row's key and a loaded row's snapshot, so the next commit writes both again", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-commit-rollback");
        const repository = new MemberRepository();
        const loadedId = Number((await harness.adminExecute(
            "insert into voltis_live_commit_members (email) values ('loaded@example.test') returning id"
        )).rows[0]?.["id"]);
        const workFailure = new Error("the work fails after its flushes");

        await unitOfWork.inRequest(async () =>
        {
            const loaded = await repository.findOrFail(loadedId);
            const created = repository.make({ email: "created@example.test" });

            const caught = await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                loaded.email = "edited@example.test";
                repository.stage(loaded);
                repository.stage(created);
                await unitOfWork.engine.commit();

                throw workFailure;
            }));

            expect(caught).toBe(workFailure);
            expect(Object.hasOwn(created, "id")).toBe(false);
            expect(await storedEmails()).toEqual(["loaded@example.test"]);

            // The loaded row keeps its edit in memory, and its snapshot is
            // back to what was loaded, so the edit is a change once more.
            repository.stage(loaded);
            repository.stage(created);
            await unitOfWork.engine.commit();
        });

        expect(await storedEmails()).toEqual(["created@example.test", "edited@example.test"]);
    });
});

describe("work beside a flush", () => {
    liveTest("a read beside a flush under Promise.all waits for it, then runs in the same transaction and sees the flushed row", async () => {
        const applicationName = "voltis-live-commit-beside";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new MemberRepository();
        const rival = await holdEmailInRival("voltis-live-commit-beside-rival", "contended@example.test");

        const readBeside = await unitOfWork.inRequest(async () => await unitOfWork.engine.transactional(async () =>
        {
            repository.stage(repository.make({ email: "contended@example.test" }));

            const [, siblingRows] = await Promise.all([
                unitOfWork.engine.commit(),
                (async () =>
                {
                    // Issued while the flush's INSERT waits on the rival, so
                    // the read meets the flush in progress.
                    await backendWaitingOnLock(applicationName);

                    const sibling = db().select("select email from voltis_live_commit_members order by email");

                    await rival.execute({ text: "rollback", parameters: [] });

                    return await sibling;
                })(),
            ]);

            return siblingRows.map((row) => row["email"]);
        }));

        expect(readBeside).toEqual(["contended@example.test"]);
        expect(await storedEmails()).toEqual(["contended@example.test"]);
    }, 15_000);
});

// Commits take turns within one transaction, and outside any, but never
// across transactions: a commit of one transaction waiting in JavaScript
// for a commit of another, blocked on a row lock the first holds, would
// wait on a transaction Postgres sees as idle — a cycle its deadlock
// detector cannot see. Each case's statement timeout ends what would
// otherwise hang, so a regression fails here rather than stalling.
describe("commits of sibling transactions against voltis_test", () => {
    function bindTimedUnitOfWork(applicationName: string): LiveUnitOfWork
    {
        const unitOfWork = LiveUnitOfWork.bind(harness, {
            applicationName: applicationName,
            withEncryption: false,
            connectionOverrides: { statementTimeoutMs: 4_000 },
        });

        boundUnitsOfWork.push(unitOfWork);

        return unitOfWork;
    }

    async function storedAuthorNames(): Promise<readonly string[]>
    {
        return (await harness.adminExecute("select name from voltis_live_commit_authors order by id")).rows.map((row) => String(row["name"]));
    }

    liveTest("a transaction's commit never waits for another transaction's commit that is blocked on the first one's row lock", async () => {
        const applicationName = "voltis-live-sibling-commits";
        const unitOfWork = bindTimedUnitOfWork(applicationName);
        const repository = new AuthorRepository();

        await harness.adminExecuteRaw("insert into voltis_live_commit_authors (id, name) values (1, 'a'), (2, 'b')");

        const outcomes = await unitOfWork.inRequest(async () =>
        {
            const firstHoldsRowOne = Promise.withResolvers<void>();
            const secondWaitsOnRowOne = Promise.withResolvers<void>();

            const first = unitOfWork.engine.transactional(async () =>
            {
                const author = await repository.findOrFail(1);

                author.name = "a by first";
                repository.stage(author);
                await unitOfWork.engine.commit();
                firstHoldsRowOne.resolve();
                await secondWaitsOnRowOne.promise;

                const other = await repository.findOrFail(2);

                other.name = "b by first";
                repository.stage(other);
                await unitOfWork.engine.commit();
            });
            const second = unitOfWork.engine.transactional(async () =>
            {
                await firstHoldsRowOne.promise;

                const author = await repository.findOrFail(1);

                author.name = "a by second";
                repository.stage(author);
                await unitOfWork.engine.commit();
            });

            await firstHoldsRowOne.promise;
            await backendWaitingOnLock(applicationName);
            secondWaitsOnRowOne.resolve();

            return await Promise.allSettled([first, second]);
        });

        expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
        expect(await storedAuthorNames()).toEqual(["a by second", "b by first"]);
    }, 15_000);

    liveTest("a commit outside any transaction blocked on a transaction's row lock leaves that transaction's next commit free to run", async () => {
        const applicationName = "voltis-live-unscoped-commit";
        const unitOfWork = bindTimedUnitOfWork(applicationName);
        const repository = new AuthorRepository();

        await harness.adminExecuteRaw("insert into voltis_live_commit_authors (id, name) values (1, 'a'), (2, 'b')");

        const outcomes = await unitOfWork.inRequest(async () =>
        {
            const transactionHoldsRowOne = Promise.withResolvers<void>();
            const outsideCommitWaits = Promise.withResolvers<void>();
            const author = await repository.findOrFail(1);

            const insideTransaction = unitOfWork.engine.transactional(async () =>
            {
                author.name = "a inside";
                repository.stage(author);
                await unitOfWork.engine.commit();
                transactionHoldsRowOne.resolve();
                await outsideCommitWaits.promise;

                const other = await repository.findOrFail(2);

                other.name = "b inside";
                repository.stage(other);

                // The write staged outside, which the commit outside is
                // still writing, is left to it.
                await unitOfWork.engine.commit();
            });
            const outsideAnyTransaction = (async () =>
            {
                await transactionHoldsRowOne.promise;
                author.name = "a outside";
                repository.stage(author);
                await unitOfWork.engine.commit();
            })();

            await transactionHoldsRowOne.promise;
            await backendWaitingOnLock(applicationName);
            outsideCommitWaits.resolve();

            return await Promise.allSettled([insideTransaction, outsideAnyTransaction]);
        });

        expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
        expect(await storedAuthorNames()).toEqual(["a outside", "b inside"]);
    }, 15_000);

    liveTest("two sibling transactions each waiting on the other's row lock reach Postgres's deadlock detector, which ends one", async () => {
        const applicationName = "voltis-live-sibling-deadlock";
        const unitOfWork = bindTimedUnitOfWork(applicationName);
        const repository = new AuthorRepository();

        await harness.adminExecuteRaw("insert into voltis_live_commit_authors (id, name) values (1, 'a'), (2, 'b')");

        const outcomes = await unitOfWork.inRequest(async () =>
        {
            const firstHoldsRowOne = Promise.withResolvers<void>();
            const secondHoldsRowTwo = Promise.withResolvers<void>();
            const firstWaitsOnRowTwo = Promise.withResolvers<void>();

            const writeAuthor = async (id: number, name: string): Promise<void> =>
            {
                const author = await repository.findOrFail(id);

                author.name = name;
                repository.stage(author);
                await unitOfWork.engine.commit();
            };

            const first = unitOfWork.engine.transactional(async () =>
            {
                await writeAuthor(1, "a by first");
                firstHoldsRowOne.resolve();
                await secondHoldsRowTwo.promise;
                await writeAuthor(2, "b by first");
            });
            const second = unitOfWork.engine.transactional(async () =>
            {
                await firstHoldsRowOne.promise;
                await writeAuthor(2, "b by second");
                secondHoldsRowTwo.resolve();
                await firstWaitsOnRowTwo.promise;
                await writeAuthor(1, "a by second");
            });

            await secondHoldsRowTwo.promise;
            await backendWaitingOnLock(applicationName);
            firstWaitsOnRowTwo.resolve();

            return await Promise.allSettled([first, second]);
        });

        const rejections = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");

        expect(rejections).toHaveLength(1);
        expect(rejections[0]?.reason).toBeInstanceOf(DeadlockDetectedError);
        expect(await storedAuthorNames()).toEqual(outcomes[0]?.status === "fulfilled" ? ["a by first", "b by first"] : ["a by second", "b by second"]);
    }, 15_000);
});

