import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { LiveManagerOptions } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * Table repositories against a real PostgreSQL server: rows read,
 * edited and written back through the unit of work, with what only the
 * server can show — the identity map over real rows, the `.read` and
 * `.write` pins on their own pools, an int8 key past the numbers' safe
 * range, edits made inside jsonb, array and bytea cells, an encrypted
 * column, keys spelled another way the server reads, a key no row can
 * hold looked up inside a transaction that still commits, and a
 * transaction's own work dropped at its real COMMIT or ROLLBACK when no
 * commit inside it took the work.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "repositories" });

const notes = table("voltis_live_repo_notes", { id: idPrimaryKey(), body: text() });
const ledgers = table("voltis_live_repo_ledgers", { id: bigint().primaryKey(), entry: text() });
const tags = table("voltis_live_repo_tags", { id: uuid().primaryKey(), label: text() });
const documents = table("voltis_live_repo_documents", {
    id: idPrimaryKey(),
    profile: jsonb<{ name: string; address: { city: string } }>(),
    scores: integer().array(),
    payload: bytea(),
});
const secrets = table("voltis_live_repo_secrets", { id: idPrimaryKey(), owner: text(), secret: text().encrypted() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;
}

class SecretRepository extends TableRepository<typeof secrets>
{
    protected readonly table = secrets;
}

/** Two uuids as the server stores and returns them: lowercase, in their hyphenated groups. */
const STORED_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const SECOND_STORED_UUID = "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";

const TABLE_NAMES = [
    "voltis_live_repo_notes",
    "voltis_live_repo_ledgers",
    "voltis_live_repo_tags",
    "voltis_live_repo_documents",
    "voltis_live_repo_secrets",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string, options: Partial<LiveManagerOptions> = {}): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false, ...options });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** Inserts a note through the admin connection, and hands back its id. */
async function storedNoteId(body: string): Promise<number>
{
    const result = await harness.adminExecute("insert into voltis_live_repo_notes (body) values ($1) returning id", [body]);

    return Number(result.rows[0]?.["id"]);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_repo_notes (id bigint generated always as identity primary key, body text not null);
        create table voltis_live_repo_ledgers (id bigint primary key, entry text not null);
        create table voltis_live_repo_tags (id uuid primary key, label text not null);
        create table voltis_live_repo_documents (
            id bigint generated always as identity primary key,
            profile jsonb not null,
            scores integer[] not null,
            payload bytea not null
        );
        -- An encrypted column stores a token, so its SQL type is text.
        create table voltis_live_repo_secrets (id bigint generated always as identity primary key, owner text not null, secret text not null);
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
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("table repositories against voltis_test", () => {
    liveTest("a request finding one row three ways holds one object, its commit writes the edit, and the next request reads the row afresh", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-identity");
        const repository = new NoteRepository();
        const noteId = await storedNoteId("first draft");

        const firstObject = await unitOfWork.inRequest(async () =>
        {
            const found = await repository.findOrFail(noteId);

            expect(await repository.query().where(notes.id.eq(noteId)).first()).toBe(found);
            expect((await repository.findMany([noteId]))[0]).toBe(found);

            found.body = "second draft";
            repository.stage(found);
            await unitOfWork.engine.commit();

            return found;
        });

        // The next request's object is its own: read inside that request,
        // since the first request's object answers nothing once it ended.
        const reread = await unitOfWork.inRequest(async () =>
        {
            const found = await repository.findOrFail(noteId);

            return { isFirstObject: found === firstObject, body: found.body };
        });

        expect(reread).toEqual({ isFirstObject: false, body: "second draft" });
        expect((await harness.adminExecute("select body from voltis_live_repo_notes where id = $1", [noteId])).rows).toEqual([{ body: "second draft" }]);
    });

    liveTest("the .read and .write pins run on their own pools, told apart by the application name each side connects under", async () => {
        const writeSideName = "voltis-live-repo-pins";
        const readSideName = "voltis-live-repo-pins-read";
        const unitOfWork = bindUnitOfWork(writeSideName, { connectionOverrides: { read: { applicationName: readSideName } } });
        const repository = new NoteRepository();
        const noteId = await storedNoteId("pinned");

        // Each pin reads in a request of its own, since a row one request
        // holds is answered from its identity map whichever pin asks.
        // Presence checks after use: each backend is idle in its pool
        // until release.
        await unitOfWork.inRequest(async () => await repository.read.findOrFail(noteId));
        expect([await backendCount(harness, readSideName), await backendCount(harness, writeSideName)]).toEqual([1, 0]);

        await unitOfWork.inRequest(async () => await repository.write.findOrFail(noteId));
        expect([await backendCount(harness, readSideName), await backendCount(harness, writeSideName)]).toEqual([1, 1]);
    });

    liveTest("an int8 key past the numbers' safe range is found by its digits and written back to that row, never a neighbour", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-int8");
        const repository = new LedgerRepository();

        await harness.adminExecuteRaw(
            "insert into voltis_live_repo_ledgers (id, entry) values (9007199254740992, 'the neighbour'), (9007199254740993, 'opening balance')"
        );

        await unitOfWork.inRequest(async () =>
        {
            const ledger = await repository.findOrFail("9007199254740993");

            expect(ledger.id).toBe("9007199254740993");

            ledger.entry = "corrected balance";
            repository.stage(ledger);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id::text as id, entry from voltis_live_repo_ledgers order by id")).rows).toEqual([
            { id: "9007199254740992", entry: "the neighbour" },
            { id: "9007199254740993", entry: "corrected balance" },
        ]);
    });

    liveTest("edits made inside a jsonb document and an array are changes, and a bytea cell changes by assignment, since it is handed out as a copy: the commit writes each, and the server holds them", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-cells");
        const repository = new DocumentRepository();
        const inserted = await harness.adminExecute(
            "insert into voltis_live_repo_documents (profile, scores, payload) values ($1, '{1,2}', '\\x0102') returning id",
            [JSON.stringify({ name: "Ann", address: { city: "Leeds" } })]
        );
        const documentId = Number(inserted.rows[0]?.["id"]);

        await unitOfWork.inRequest(async () =>
        {
            const document = await repository.findOrFail(documentId);

            document.profile.address.city = "York";
            // The cell is typed readonly; an edit made in place anyway still counts.
            (document.scores as number[]).push(3);
            // A bytes cell is handed out as a copy, so it changes by assignment.
            const payload = document.payload;

            payload[0] = 0xff;
            document.payload = payload;
            repository.stage(document);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute(
            "select profile, scores, encode(payload, 'hex') as payload from voltis_live_repo_documents where id = $1",
            [documentId]
        )).rows).toEqual([{ profile: { name: "Ann", address: { city: "York" } }, scores: [1, 2, 3], payload: "ff02" }]);
    });

    liveTest("an encrypted column through a repository: the commit stores a token, never the plaintext, a find hands the plaintext back, and an edit stores a new token", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-encrypted", { withEncryption: true });
        const repository = new SecretRepository();
        const storedToken = async (): Promise<string> =>
            String((await harness.adminExecute("select secret from voltis_live_repo_secrets")).rows[0]?.["secret"]);

        const secretId = await unitOfWork.inRequest(async () =>
        {
            const made = repository.make({ owner: "ann", secret: "the first secret" });

            repository.stage(made);
            await unitOfWork.engine.commit();

            return repository.persisted(made).id;
        });
        const firstToken = await storedToken();

        await unitOfWork.inRequest(async () =>
        {
            const found = await repository.findOrFail(secretId);

            expect(found.secret).toBe("the first secret");

            found.secret = "the second secret";
            repository.stage(found);
            await unitOfWork.engine.commit();
        });
        const secondToken = await storedToken();

        expect([firstToken.includes("the first secret"), secondToken.includes("the second secret"), secondToken === firstToken]).toEqual([false, false, false]);
        expect(await unitOfWork.inRequest(async () => (await repository.findOrFail(secretId)).secret)).toBe("the second secret");
    });

    liveTest("keys spelled another way the server reads are stored: an uppercase and a braced uuid, and an int8 with leading zeros, each row then holding its key as stored", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-key-spellings");
        const tagRepository = new TagRepository();
        const ledgerRepository = new LedgerRepository();

        await unitOfWork.inRequest(async () =>
        {
            const madeTags = [
                tagRepository.make({ id: STORED_UUID.toUpperCase(), label: "uppercase" }),
                tagRepository.make({ id: `{${SECOND_STORED_UUID}}`, label: "braced" }),
            ];
            const madeLedger = ledgerRepository.make({ id: "007", entry: "leading zeros" });

            for (const madeTag of madeTags)
            {
                tagRepository.stage(madeTag);
            }

            ledgerRepository.stage(madeLedger);
            await unitOfWork.engine.commit();

            expect([...madeTags.map((madeTag) => madeTag.id), madeLedger.id]).toEqual([STORED_UUID, SECOND_STORED_UUID, "7"]);
            expect(await tagRepository.find(STORED_UUID)).toBe(madeTags[0] as never);
            expect(await ledgerRepository.find("7")).toBe(madeLedger as never);
        });

        expect((await harness.adminExecute(
            "select id::text as id, label from voltis_live_repo_tags union all select id::text, entry from voltis_live_repo_ledgers order by 1"
        )).rows).toEqual([
            { id: "7", label: "leading zeros" },
            { id: STORED_UUID, label: "uppercase" },
            { id: SECOND_STORED_UUID, label: "braced" },
        ]);
    });

    liveTest("a key no row can hold, looked up inside transactional(): nothing is found or sent, and the transaction still commits its other work", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-unreadable-key");
        const noteRepository = new NoteRepository();
        const tagRepository = new TagRepository();

        const lookups = await unitOfWork.inRequest(async () => await unitOfWork.engine.transactional(async () =>
        {
            noteRepository.stage(noteRepository.make({ body: "written beside the lookups" }));
            await unitOfWork.engine.commit();

            // Sent, any of these would fail the statement, 22P02, and
            // abort the transaction around it.
            return {
                found: await tagRepository.find("not-a-uuid"),
                foundMany: await tagRepository.findMany(["not-a-uuid", "{also-not-a-uuid}"]),
                refusal: await FailureCapture.rejection(async () => await tagRepository.findOrFail("not-a-uuid"), EntityNotFoundError),
            };
        }));

        expect([lookups.found, lookups.foundMany, lookups.refusal.operation]).toEqual([null, [], "findOrFail()"]);
        expect((await harness.adminExecute("select body from voltis_live_repo_notes")).rows).toEqual([{ body: "written beside the lookups" }]);
    });
});

describe("a transaction owns what its work stages, against voltis_test", () => {
    liveTest("a write staged inside transactional() with no commit() inside never reaches the table: the real COMMIT drops it, and the request's commit after writes nothing", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-uncommitted-work");
        const repository = new NoteRepository();

        await unitOfWork.inRequest(async () =>
        {
            await unitOfWork.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged, never committed" }));
            });
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select count(*)::int as stored from voltis_live_repo_notes")).rows).toEqual([{ stored: 0 }]);
    });

    liveTest("a write staged inside transactional() that rolls back never reaches the table though the request commits afterwards, while the one staged before the transaction is written", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-repo-rolled-back-work");
        const repository = new NoteRepository();

        await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transaction" }));

            await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside, rolled back" }));

                throw new Error("the work fails, so the transaction rolls back");
            }));
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from voltis_live_repo_notes")).rows).toEqual([{ body: "staged before the transaction" }]);
    });
});
