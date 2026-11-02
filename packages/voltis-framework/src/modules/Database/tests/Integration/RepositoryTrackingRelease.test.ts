import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import type { RepositoryQuery } from "@voltis/modules/Database/Orm/Repositories/RepositoryQuery";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a request keeps what its unit of work tracks bounded: a `chunk()`
 * walk drops each batch from the identity map — its rows, and the rows
 * their relations loaded — before it reads the next, while an object
 * the request held before the walk, or one it staged, is kept, and an
 * object the app keeps from a released batch keeps its record, while a
 * released row the app does not keep can be collected; a batch whose
 * loading throws is dropped the same way before its error ends the
 * walk, in both forms, while a batch the app's own code throws on
 * stays; once a request has ended, nothing the unit of work keeps holds
 * what it tracked, since the engine every request shares keeps each
 * record weakly; and the tracking warning fires once per scope, in
 * every environment, when the identity map passes its threshold.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const accounts = table("accounts", { id: idPrimaryKey(), email: text() });
const wallets = table("wallets", { id: idPrimaryKey(), owner: text() });
const walletCards = table("wallet_cards", { id: idPrimaryKey(), walletId: foreignId((): ReferencedColumn => wallets.id), label: text() });

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}

/**
 * What an entity's `reconstitute()` throws for a stored row its rule
 * refuses, as a rule tightened after a row was stored refuses that row
 * when it is read.
 */
class StoredRowRefusedError extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "StoredRowRefusedError";
    }
}

class Account extends AggregateRoot<number>
{
    private readonly email: string;

    private constructor(identity: Identity<number>, email: string)
    {
        super(identity);
        this.email = email;
    }

    /** Refuses a stored email holding no `@`. */
    public static reconstitute(id: number, email: string): Account
    {
        if (email.includes("@") === false)
        {
            throw new StoredRowRefusedError("A stored account email holds no '@'.");
        }

        return new Account(Identity.of(id), email);
    }

    public getEmail(): string
    {
        return this.email;
    }
}

class AccountRepository extends AggregateRepository<typeof accounts, Account>
{
    protected readonly table = accounts;

    protected toDomain(row: InferRow<typeof accounts>): Account
    {
        return Account.reconstitute(row.id, row.email);
    }

    protected toRow(account: Account): InferInsert<typeof accounts>
    {
        return { email: account.getEmail() };
    }
}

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
    private readonly owner: string;
    private readonly cards: WalletCard[];

    private constructor(identity: Identity<number>, owner: string, cards: WalletCard[])
    {
        super(identity);
        this.owner = owner;
        this.cards = cards;
    }

    /**
     * Refuses a stored wallet with no owner — once its cards are built,
     * since a root is built from its parts.
     */
    public static reconstitute(id: number, owner: string, cards: WalletCard[]): Wallet
    {
        if (owner === "")
        {
            throw new StoredRowRefusedError("A stored wallet has no owner.");
        }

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
}

type WalletParts = { readonly cards: WalletCard[] };

/** An aggregate repository whose root owns one kind of part, built and tracked before the root itself. */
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

/** The part of a repository query a walk uses. */
type ChunkedQuery = Pick<RepositoryQuery<AnyTable, object, boolean>, "chunk">;

/** What a walk does with each batch it is handed: the callback form's callback, or the for await form's loop body. */
type BatchHandler = (batch: readonly object[]) => void;

/** A walk over a query in one of chunk()'s forms, settling as the walk ends. */
type ChunkForm = readonly [string, (query: ChunkedQuery, handleBatch: BatchHandler) => Promise<void>];

/**
 * A repository query's two `chunk()` forms, each walking its query in
 * batches of two and handing every batch to `handleBatch`, so a case
 * runs once per form.
 */
const chunkForms: readonly ChunkForm[] = [
    ["the callback form", async (query, handleBatch) => await query.chunk(2, handleBatch)],
    [
        "the for await form",
        async (query, handleBatch) =>
        {
            for await (const batch of query.chunk(2))
            {
                handleBatch(batch);
            }
        },
    ],
];

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

const storedUsers: readonly DatabaseRow[] = [{ id: 1, name: "ann" }, { id: 2, name: "bob" }, { id: 3, name: "cat" }, { id: 4, name: "dan" }];

/** `rows`, held in a fresh fake bound for one case. */
function bindHeldRows(rows: Readonly<Record<string, readonly DatabaseRow[]>>, options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options);

    for (const [tableName, tableRows] of Object.entries(rows))
    {
        database.hold(tableName, tableRows);
    }

    boundDatabases.push(database);

    return database;
}

/** Four users and four posts, held in key order: posts 1 and 3 by ann, 2 and 4 by bob. */
function bindStoredRows(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    return bindHeldRows({
        users: storedUsers,
        posts: [
            { id: 1, title: "one", author_id: 1 },
            { id: 2, title: "two", author_id: 2 },
            { id: 3, title: "three", author_id: 1 },
            { id: 4, title: "four", author_id: 2 },
        ],
    }, options);
}

/**
 * The same four users, and four posts whose last names an author no row
 * holds — posts 1 and 3 by ann, 2 by bob, 4 by user 99 — so a walk in
 * batches of two loads the first batch's authors and is refused at the
 * second's, once it has tracked posts 3 and 4 and ann.
 */
function bindPostsWithADanglingAuthor(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    return bindHeldRows({
        users: storedUsers,
        posts: [
            { id: 1, title: "one", author_id: 1 },
            { id: 2, title: "two", author_id: 2 },
            { id: 3, title: "three", author_id: 1 },
            { id: 4, title: "four", author_id: 99 },
        ],
    }, options);
}

/**
 * Four accounts in key order, the last holding an email
 * `Account.reconstitute()` refuses, so a walk in batches of two builds
 * the first batch and is refused at the second's, once it has built and
 * tracked account 3.
 */
function bindAccountsWithARefusedEmail(): FakeOrmDatabase
{
    return bindHeldRows({
        accounts: [
            { id: 1, email: "first@example.test" },
            { id: 2, email: "second@example.test" },
            { id: 3, email: "third@example.test" },
            { id: 4, email: "fourth.example.test" },
        ],
    });
}

/**
 * Four wallets with a card each, held in key order, the third with no
 * owner, so a walk in batches of two builds the first batch and is
 * refused at the second's first wallet — once that wallet's card is
 * built and tracked, and before the wallet itself is.
 */
function bindWalletsWithAnOwnerlessWallet(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    return bindHeldRows({
        wallets: [{ id: 1, owner: "Ada" }, { id: 2, owner: "Grace" }, { id: 3, owner: "" }, { id: 4, owner: "Edsger" }],
        wallet_cards: [
            { id: 11, wallet_id: 1, label: "Visa" },
            { id: 21, wallet_id: 2, label: "Amex" },
            { id: 31, wallet_id: 3, label: "Maestro" },
            { id: 41, wallet_id: 4, label: "Discover" },
        ],
    }, options);
}

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);
    log().setLevel(LogLevel.DEBUG);

    return transport;
}

/** The statements sent while `work` ran. */
async function statementsDuring(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<number>
{
    const statementsBefore = database.statements().length;

    await work();

    return database.statements().length - statementsBefore;
}

/**
 * The names of the rows the request still holds, of those `finds` asks
 * for, each once and in order: a held row is answered from the identity
 * map with no statement sent, where a row the request let go of is read
 * afresh.
 */
async function rowsStillHeld(database: FakeOrmDatabase, finds: Readonly<Record<string, () => Promise<unknown>>>): Promise<readonly string[]>
{
    const heldRowNames: string[] = [];

    for (const [rowName, find] of Object.entries(finds))
    {
        if (await statementsDuring(database, find) === 0)
        {
            heldRowNames.push(rowName);
        }
    }

    return heldRowNames;
}

/**
 * Walks the users one at a time and hands back a weak reference to each
 * batch's row, keeping nothing else of the walk: once it returns, only
 * the unit of work, if anything, can hold those rows.
 */
async function walkKeepingEachRowWeakly(repository: UserRepository): Promise<readonly WeakRef<object>[]>
{
    const rowReferences: WeakRef<object>[] = [];

    for await (const batch of repository.query().chunk(1))
    {
        rowReferences.push(new WeakRef(batch[0] as object));
    }

    return rowReferences;
}

/**
 * Runs a request that renames ann, for the `run`th time, and commits it,
 * and hands back a weak reference to her row, keeping nothing else of
 * the request: once it returns, only the unit of work, if anything, can
 * hold the row.
 */
async function commitAnEditInAnEndedRequest(database: FakeOrmDatabase, repository: UserRepository, run: number): Promise<WeakRef<object>>
{
    return await runInEndingTestRequestScope(async () =>
    {
        const ann = await repository.findOrFail(1);

        ann.name = `anna ${run}`;
        repository.stage(ann);
        await database.engine.commit();

        return new WeakRef(ann);
    });
}

/** The tracking warnings logged so far. */
async function trackingWarnings(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN && record.message.includes("more than its warning threshold"))
        .map((record) => record.context);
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

describe("a chunk() walk", () => {
    test("drops each batch from the identity map before it reads the next: a later find() of an earlier batch's row reads it afresh, as a new object", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const batches: (readonly object[])[] = [];

            for await (const batch of repository.query().chunk(2))
            {
                batches.push(batch);
            }

            const [firstBatch] = batches;
            const ann = firstBatch?.[0];
            let found: object | null = null;

            expect(batches.map((batch) => batch.length)).toEqual([2, 2]);
            expect(await statementsDuring(database, async () => { found = await repository.find(1); })).toBe(1);
            expect(found).not.toBe(ann);
        });
    });

    test("keeps tracking an object the request held before the walk, though a batch reaches it again", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            for await (const batch of repository.query().chunk(2))
            {
                void batch;
            }

            expect(await statementsDuring(database, async () => expect(await repository.find(1)).toBe(ann))).toBe(0);
        });
    });

    test("an object staged from a released batch still commits", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            for await (const batch of repository.query().chunk(2))
            {
                const [firstUser] = batch;

                if (firstUser?.id === 1)
                {
                    firstUser.name = "anna";
                    repository.stage(firstUser);
                }
            }

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "users" set "name" = $1 where "users"."id" = $2']);
    });

    test("an object kept from a released batch keeps its record: changed and staged after the walk, it commits as an UPDATE", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const keptUsers: MutableRow<typeof users>[] = [];

            for await (const batch of repository.query().chunk(2))
            {
                keptUsers.push(...batch.filter((user) => user.id === 1));
            }

            const [keptUser] = keptUsers;

            if (keptUser === undefined)
            {
                throw new Error("The walk reads user 1 in its first batch.");
            }

            expect(database.engine.isTracked(keptUser)).toBe(true);

            keptUser.name = "anna";
            repository.stage(keptUser);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "users" set "name" = $1 where "users"."id" = $2']);
    });

    test("releases the rows a batch's relations loaded too, so a related row a later batch shares is read afresh for it", async () => {
        bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const authorsByBatch: (readonly object[])[] = [];

            for await (const batch of repository.query().with(repository.relations.author).chunk(2))
            {
                authorsByBatch.push(batch.map((post) => post.author));
            }

            const [firstBatchAuthors, secondBatchAuthors] = authorsByBatch;

            // ann wrote posts 1 and 3, one in each batch: two objects.
            expect(firstBatchAuthors?.[0]).not.toBe(secondBatchAuthors?.[0]);
        });
    });

    test("a walk stopped early keeps its last batch tracked", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            let ann: object | undefined;

            for await (const batch of repository.query().chunk(2))
            {
                ann = batch[0];
                break;
            }

            expect(await statementsDuring(database, async () => expect<object | null | undefined>(await repository.find(1)).toBe(ann))).toBe(0);
        });
    });

    // Behind the slow gate: in a run of the module's suites the JIT is
    // often still compiling code the walk ran when it ends, holding rows
    // it has seen, and the probe waits the compilation out, about two
    // seconds.
    slowTest("lets go of released rows the app does not keep: they are collectable before the request ends, so a long walk's memory stays flat", async () => {
        bindStoredRows();
        const repository = new UserRepository();

        // Releasing a batch drops it from the identity map; what lets its
        // rows be collected while the request still runs is that nothing
        // else the unit of work keeps holds them — the engine's registry
        // keys each record weakly. Were either to hold them, a walk over
        // a whole table would keep the whole table in memory. The last
        // batch is not asked about, since the runtime may still hold what
        // the most recent work touched.
        await runInTestRequestScope(async () =>
        {
            const rowReferences = await walkKeepingEachRowWeakly(repository);

            expect(rowReferences).toHaveLength(4);
            expect(await GarbageCollectionProbe.stillHeld(rowReferences.slice(0, -1))).toEqual([]);
        });
    }, 15_000);

    test("the callback form releases each batch once its callback returns", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const firstUsers: object[] = [];

            await repository.query().chunk(2, (batch) =>
            {
                firstUsers.push(batch[0] as object);
            });

            let found: object | null = null;

            expect(await statementsDuring(database, async () => { found = await repository.find(1); })).toBe(1);
            expect(found).not.toBe(firstUsers[0]);
        });
    });
});

describe("a chunk() batch whose loading throws", () => {
    test.each(chunkForms)("%s lets go of a batch whose relation load is refused before the refusal ends the walk: its rows, and the related rows it loaded, are read afresh", async (_form, walk) => {
        const database = bindPostsWithADanglingAuthor();
        const postRepository = new PostRepository();
        const userRepository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(
                async () => await walk(postRepository.query().with(postRepository.relations.author), () => undefined),
                RelationIntegrityError
            );

            expect([failure.relationName, failure.tableName, failure.relatedTableName]).toEqual(["author", "posts", "users"]);
            expect(failure.message).toContain("whose foreign key points at no row of 'users'");
            expect(await rowsStillHeld(database, {
                "post 3": async () => await postRepository.find(3),
                "post 4": async () => await postRepository.find(4),
                "ann, post 3's author": async () => await userRepository.find(1),
            })).toEqual([]);
        });
    });

    test.each(chunkForms)("%s lets go of a batch whose relation's query fails: the rows it tracked before the query are read afresh", async (_form, walk) => {
        const connectionLoss = new ConnectionLostError("the fake database", "lost while reading the authors");
        const database = bindStoredRows().failNextStatementContaining('from "users"', connectionLoss);
        const postRepository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(
                async () => await walk(postRepository.query().with(postRepository.relations.author), () => undefined),
                ConnectionLostError
            );

            expect(failure.message).toContain("lost while reading the authors");
            expect(await rowsStillHeld(database, {
                "post 1": async () => await postRepository.find(1),
                "post 2": async () => await postRepository.find(2),
            })).toEqual([]);
        });
    });

    test.each(chunkForms)("%s lets go of a batch whose toDomain() refuses a stored row: a root built before the refusal is read afresh", async (_form, walk) => {
        const database = bindAccountsWithARefusedEmail();
        const accountRepository = new AccountRepository();

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(async () => await walk(accountRepository.query(), () => undefined), StoredRowRefusedError);

            expect(failure.message).toBe("A stored account email holds no '@'.");
            expect(await rowsStillHeld(database, { "account 3": async () => await accountRepository.find(3) })).toEqual([]);
        });
    });

    test.each(chunkForms)("%s lets go of the parts a batch built for a root its toDomain() then refused, though they belong to no object the walk handed out", async (_form, walk) => {
        const transport = captureLogs();
        bindWalletsWithAnOwnerlessWallet({ orm: { trackedObjectWarningThreshold: 4 } });
        const walletRepository = new WalletRepository();

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(async () => await walk(walletRepository.query(), () => undefined), StoredRowRefusedError);

            expect(failure.message).toBe("A stored wallet has no owner.");

            // The failed batch tracked card 31 alone: its wallet was refused
            // once the card was built. Let go of, the card leaves wallets 1
            // and 2, each with its card, at the threshold, and wallet 4's
            // card passes it.
            await walletRepository.findOrFail(1);
            await walletRepository.findOrFail(2);
            expect(await trackingWarnings(transport)).toEqual([]);

            await walletRepository.findOrFail(4);
        });

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 5, threshold: 4 }]);
    });

    test.each(chunkForms)("%s keeps tracking what the request held before the walk, though the batch whose loading threw reached it, and lets go of the rest of that batch", async (_form, walk) => {
        const database = bindPostsWithADanglingAuthor();
        const postRepository = new PostRepository();
        const userRepository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const heldPost = await postRepository.findOrFail(3);
            const heldAuthor = await userRepository.findOrFail(1);

            await FailureCapture.rejection(
                async () => await walk(postRepository.query().with(postRepository.relations.author), () => undefined),
                RelationIntegrityError
            );

            expect(await rowsStillHeld(database, {
                "post 3": async () => expect(await postRepository.find(3)).toBe(heldPost),
                "ann, post 3's author": async () => expect(await userRepository.find(1)).toBe(heldAuthor),
                "post 4": async () => await postRepository.find(4),
            })).toEqual(["post 3", "ann, post 3's author"]);
        });
    });

    test.each(chunkForms)("%s leaves a batch whose loading threw out of the tracking warning's count for the rest of the request", async (_form, walk) => {
        const transport = captureLogs();
        bindPostsWithADanglingAuthor({ orm: { trackedObjectWarningThreshold: 4 } });
        const postRepository = new PostRepository();
        const userRepository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(
                async () => await walk(postRepository.query().with(postRepository.relations.author), () => undefined),
                RelationIntegrityError
            );

            // The failed batch tracked posts 3 and 4 and ann. Once it is let
            // go of, the request's own reads count from nothing: its four
            // users stay at the threshold, and a fifth object passes it.
            await userRepository.all();
            expect(await trackingWarnings(transport)).toEqual([]);

            await postRepository.find(1);
        });

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 5, threshold: 4 }]);
    });

    test.each(chunkForms)("%s rejects with the scope's own refusal when the scope ends while a batch's relation loads: letting go of the batch it tracked into the ended scope does not replace it", async (_form, walk) => {
        const database = bindStoredRows();
        const postRepository = new PostRepository();
        const store = new RequestScopedInstanceStore();

        // The first batch's posts are tracked, then the scope ends while
        // their authors are read, so tracking the authors is refused.
        database.whileAnsweringNextStatementContaining('from "users"', () =>
        {
            store.dispose({ outcome: "completed" });
        });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(
                async () => await walk(postRepository.query().with(postRepository.relations.author), () => undefined),
                UnitOfWorkUnavailableError
            ),
            { store: store }
        );

        expect([refusal.reason, refusal.operation]).toEqual(["scope-ended", "chunk()"]);
    });

    test.each(chunkForms)("%s keeps the batch the app's own code throws on: what the walk lets go of when it fails is a batch it could not load", async (_form, walk) => {
        const database = bindStoredRows();
        const userRepository = new UserRepository();
        const handlingFailure = new Error("the batch's handling failed");
        let firstUser: object | undefined;

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(async () => await walk(userRepository.query(), (batch) =>
            {
                firstUser = batch[0];

                throw handlingFailure;
            }));

            expect(failure).toBe(handlingFailure);
            expect(await rowsStillHeld(database, {
                "ann, the batch's first user": async () => expect<object | null | undefined>(await userRepository.find(1)).toBe(firstUser),
            })).toEqual(["ann, the batch's first user"]);
        });
    });
});

describe("once a request has ended", () => {
    test("the unit of work holds nothing it tracked: committed rows the app lets go of are collectable, since the engine every request shares keeps each record weakly", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        // The engine is bound for the whole case, as an application binds
        // it for the life of the process, and every request shares it. Its
        // registry is a WeakMap so that a record lives only as long as its
        // object: a strong map would keep every row every request ever
        // read, with a copy of its cells, until the process exits — memory
        // that grows with traffic while everything else behaves the same.
        // The requests repeat, and the last is not asked about, since the
        // runtime may still hold what the most recent work touched.
        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld((run) => commitAnEditInAnEndedRequest(database, repository, run));

        expect(database.writeStatements()).toEqual(new Array(5).fill('update "users" set "name" = $1 where "users"."id" = $2'));
        expect(stillHeld).toEqual([]);
    }, 15_000);
});

describe("the tracking warning", () => {
    test("fires once per scope when the identity map passes its threshold, naming the counts", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 2 } });
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.findMany([1, 2]);
            expect(await trackingWarnings(transport)).toEqual([]);

            await repository.findMany([3, 4]);
        });

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 3, threshold: 2 }]);
    });

    test("fires in production too, where a request's data is largest", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 1 }, isProductionEnvironment: true });
        const repository = new UserRepository();

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 2, threshold: 1 }]);
    });

    test("stays quiet over a chunk() walk past its threshold, since each batch is released before the next is read, where reading the rows whole warns", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: 2 } });
        const repository = new UserRepository();
        const batchSizes: number[] = [];

        await runInTestRequestScope(async () =>
        {
            for await (const batch of repository.query().chunk(2))
            {
                batchSizes.push(batch.length);
            }
        });

        expect(batchSizes).toEqual([2, 2]);
        expect(await trackingWarnings(transport)).toEqual([]);

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([{ trackedObjectCount: 3, threshold: 2 }]);
    });

    test("stays quiet when the threshold is null", async () => {
        const transport = captureLogs();
        bindStoredRows({ orm: { trackedObjectWarningThreshold: null } });
        const repository = new UserRepository();

        await runInTestRequestScope(async () => await repository.all());

        expect(await trackingWarnings(transport)).toEqual([]);
    });
});
