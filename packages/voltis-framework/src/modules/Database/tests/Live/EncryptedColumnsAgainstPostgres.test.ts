import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { MakeEncryptionManagerOverrides } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * Encrypted columns at rest. The fast tier proves the plumbing; what
 * a real table adds is the only question that matters to an operator:
 * what is actually STORED.
 *
 * So every case here reads the raw column through the admin session,
 * beside the value the builder hands back. A token in the table and a
 * plaintext in the row is the whole contract, and the cross-tenant
 * case is its sharpest edge: two tables of the same name in different
 * schemas derive different purposes, so a token lifted from one
 * cannot be read as the other's even by the same application with the
 * same keys.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "encrypted" });
const TENANT_SCHEMA = harness.extraSchemaName("tenant");

const APPLICATION_NAME = "voltis-live-qb-encrypted";

const PREVIOUS_KEY = `base64:${Buffer.alloc(32, 0x11).toString("base64")}`;
const CURRENT_KEY = `base64:${Buffer.alloc(32, 0x22).toString("base64")}`;

const members = table("voltis_live_qb_encrypted_members", {
    id: serial().primaryKey(),
    email: text(),
    journal: text().encrypted().nullable(),
    profile: jsonb<{ bio: string }>().encrypted({ purpose: "users.profile" }).nullable(),
});

/** The same table name under another schema: its own purpose, so its tokens are its own. */
const tenantMembers = table(
    "voltis_live_qb_encrypted_members",
    {
        id: serial().primaryKey(),
        journal: text().encrypted().nullable(),
    },
    { schema: TENANT_SCHEMA }
);

async function withConnection<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    encryptionOverrides: MakeEncryptionManagerOverrides = {}
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, encryptionOverrides },
        async (connection) => await work(connection)
    );
}

/** The column exactly as the server holds it, read through a session that knows nothing about encryption. */
async function storedValue(columnName: string, tableName: string = `${harness.schemaName}.voltis_live_qb_encrypted_members`): Promise<unknown>
{
    const result = await harness.adminExecute(`select ${columnName} as stored from ${tableName} order by id limit 1`);

    return result.rows[0]?.["stored"];
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create schema ${TENANT_SCHEMA};
        create table voltis_live_qb_encrypted_members (
            id serial primary key,
            email text not null,
            journal text null,
            -- The column stores a TOKEN, so its SQL type is text
            -- whatever shape the plaintext has.
            profile text null
        );
        create table ${TENANT_SCHEMA}.voltis_live_qb_encrypted_members (
            id serial primary key,
            journal text null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`
        truncate voltis_live_qb_encrypted_members restart identity;
        truncate ${TENANT_SCHEMA}.voltis_live_qb_encrypted_members restart identity;
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_encrypted_members;
            drop schema if exists ${TENANT_SCHEMA} cascade;
        `);
    }

    await harness.stop();
});

describe("encrypted columns at rest", () => {
    describe("excluded() of the column in an arm", () => {
        liveTest("Regression: an arm's where may test excluded() of an encrypted column for null, and the token still lands — but comparing it by value is refused at the call, so no plaintext comparand ever reaches the wire", async () => {
            const { first, second, refusal } = await withConnection(async (connection) => {
                const upsert = (journal: string): Promise<number> => connection.insert(members)
                    .values({ id: 1, email: "ada@example.com", journal })
                    .onConflict(members.id)
                    .doUpdate({ set: { journal: excluded(members.journal) }, where: excluded(members.journal).isNotNull() })
                    .execute();

                await upsert("first entry");
                const first = await storedValue("journal");
                await upsert("second entry");
                const second = await storedValue("journal");

                let refusal: unknown = null;

                try
                {
                    (excluded(members.journal) as never as { ne(value: string): unknown }).ne("second entry");
                }
                catch (thrown)
                {
                    refusal = thrown;
                }

                return { first, second, refusal };
            });

            // The arm ran on the wire: one row, re-sealed as a new token.
            expect((await harness.adminExecute("select count(*) as total from voltis_live_qb_encrypted_members")).rows[0]?.["total"]).toBe("1");
            expect(first).not.toBe(second);
            expect(await withConnection(async (connection) => await connection.from(members).value(members.journal))).toBe("second entry");

            expect(refusal).toBeInstanceOf(QueryBuildError);
            expect((refusal as QueryBuildError).message).toContain("excluded() of the encrypted column 'journal' cannot be compared by value");
        });
    });

    describe("a conflict target", () => {
        liveTest("Regression: an encrypted column is refused as an onConflict() target — the server proves why: two writes of one plaintext are two tokens, and a unique index over them never collides", async () => {
            await harness.adminExecuteRaw("create unique index voltis_live_qb_encrypted_members_journal_key on voltis_live_qb_encrypted_members (journal)");

            try
            {
                // The premise, on the wire: the same plaintext lands TWICE under a
                // unique index, because each write sealed a different token.
                const tokens = await withConnection(async (connection) => {
                    await connection.insert(members).values({ email: "ada@example.com", journal: "the same secret" }).execute();
                    await connection.insert(members).values({ email: "ada@example.com", journal: "the same secret" }).execute();

                    return (await harness.adminExecute("select journal from voltis_live_qb_encrypted_members order by id")).rows.map((row) => row["journal"]);
                });

                expect(tokens).toHaveLength(2);
                expect(tokens[0]).not.toBe(tokens[1]);

                // So an upsert keyed on the column could never take its arm: the
                // builder refuses it at the call, before any socket is touched.
                const refusal = await withConnection(async (connection) => {
                    try
                    {
                        connection.insert(members).values({ email: "ada@example.com", journal: "the same secret" }).onConflict(members.journal as never);
                    }
                    catch (thrown)
                    {
                        return thrown;
                    }

                    throw new Error("expected onConflict() to refuse the encrypted column");
                });

                expect(refusal).toBeInstanceOf(QueryBuildError);
                expect((refusal as QueryBuildError).message).toContain("onConflict() cannot target the encrypted column 'journal' of 'voltis_live_qb_encrypted_members'");
                expect((await harness.adminExecute("select count(*) as total from voltis_live_qb_encrypted_members")).rows[0]?.["total"]).toBe("2");
            }
            finally
            {
                await harness.adminExecuteRaw("drop index if exists voltis_live_qb_encrypted_members_journal_key");
            }
        });
    });

    describe("what is stored, and what comes back", () => {
        liveTest("the table holds a TOKEN while the row holds the plaintext", async () => {
            const readBack = await withConnection(async (connection) => {
                await connection.insert(members).values({ email: "ada@example.com", journal: "the entry" }).execute();

                return await connection.from(members).select(members.journal).value(members.journal);
            });

            const stored = await storedValue("journal");

            expect(readBack).toBe("the entry");
            expect(typeof stored).toBe("string");
            expect(stored).not.toBe("the entry");
            expect(String(stored)).not.toContain("the entry");
        });

        liveTest("a JSON-kind column stores one token, not a document — the server sees ciphertext, never the fields", async () => {
            const readBack = await withConnection(async (connection) => {
                await connection.insert(members).values({ email: "ada@example.com", profile: { bio: "hello" } }).execute();

                return await connection.from(members).select(members.profile).value(members.profile);
            });

            const stored = await storedValue("profile");

            expect(readBack).toEqual({ bio: "hello" });
            expect(typeof stored).toBe("string");
            expect(String(stored)).not.toContain("hello");
        });

        liveTest("a null stays SQL NULL — there is nothing to encrypt, and a token would not be null", async () => {
            await withConnection(
                async (connection) => await connection.insert(members).values({ email: "ada@example.com" }).execute()
            );

            expect(await storedValue("journal")).toBeNull();
        });

        liveTest("an UPDATE re-encrypts: the stored token changes while the plaintext reads back as written", async () => {
            const { first, second } = await withConnection(async (connection) => {
                await connection.insert(members).values({ email: "ada@example.com", journal: "first" }).execute();

                const firstStored = await storedValue("journal");

                await connection.update(members).set({ journal: "second" }).where(members.email.eq("ada@example.com")).execute();

                return { first: firstStored, second: await connection.from(members).value(members.journal) };
            });

            expect(second).toBe("second");
            expect(await storedValue("journal")).not.toBe(first);
        });

        liveTest("a WHERE cannot search the column — the database holds only ciphertext, and the type layer says so", async () => {
            // The refusal is doubled, so this is the runtime half seen
            // through the wired connection.
            await withConnection(async (connection) => {
                await connection.insert(members).values({ email: "ada@example.com", journal: "the entry" }).execute();

                const searchable = await harness.adminExecute(
                    "select count(*)::int as total from voltis_live_qb_encrypted_members where journal = 'the entry'"
                );

                expect(searchable.rows[0]?.["total"]).toBe(0);
            });
        });

        liveTest("Regression: EXCEPT ALL refuses an encrypted projection before unequal tokens can defeat the exclusion", async () => {
            await withConnection(async (connection) => {
                await connection.insert(members).values([
                    { email: "left@example.com", journal: "the same entry" },
                    { email: "right@example.com", journal: "the same entry" },
                ]).execute();

                const stored = await harness.adminExecute(
                    "select journal from voltis_live_qb_encrypted_members order by id"
                );

                // Randomised encryption gives equal plaintexts unequal
                // tokens, while EXCEPT ALL still compares them for equality.
                expect(stored.rows[0]?.["journal"]).not.toBe(stored.rows[1]?.["journal"]);

                const left = connection.from(members).select(members.journal).where(members.id.eq(1));
                const right = connection.from(members).select(members.journal).where(members.id.eq(2));
                const setOperation = left as never as { exceptAll(other: unknown): unknown };
                const buildExceptAll = (): unknown => setOperation.exceptAll(right);

                expect(buildExceptAll).toThrow(QueryBuildError);
                expect(buildExceptAll).toThrow("exceptAll() cannot use the encrypted column 'journal'");
            });
        });
    });

    describe("a token belongs to its own column, and its own schema", () => {
        liveTest("a token lifted from another SCHEMA's column of the same name does not decrypt", async () => {
            await withConnection(async (connection) => {
                await connection.insert(tenantMembers).values({ journal: "tenant a's entry" }).execute();
            });

            const tenantToken = await storedValue("journal", `${TENANT_SCHEMA}.voltis_live_qb_encrypted_members`);

            // The same application, the same keys, the other table.
            await harness.adminExecute(
                "insert into voltis_live_qb_encrypted_members (email, journal) values ($1, $2)",
                ["ada@example.com", String(tenantToken)]
            );

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(() => connection.from(members).value(members.journal))
            );

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as Error).message).toContain("journal");
            expect((rejection as Error).message).not.toContain(String(tenantToken));
        });

        liveTest("a tampered token is refused, and the message carries neither the cell nor the plaintext", async () => {
            await withConnection(
                async (connection) => await connection.insert(members).values({ email: "a", journal: "the entry" }).execute()
            );

            const stored = String(await storedValue("journal"));
            const tampered = `${stored.slice(0, -2)}${stored.slice(-2) === "AA" ? "BB" : "AA"}`;

            await harness.adminExecute("update voltis_live_qb_encrypted_members set journal = $1", [tampered]);

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(() => connection.from(members).value(members.journal))
            );

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as Error).message).not.toContain(tampered);
        });

        liveTest("a token moved from one ROW to another still decrypts — the purpose binds the column, not the row", async () => {
            // Worth knowing rather than assuming: row-level binding
            // would need the row's own identity in the AAD, which the
            // column purpose deliberately does not carry.
            await withConnection(async (connection) => {
                await connection.insert(members).values([
                    { email: "ada@example.com", journal: "ada's entry" },
                    { email: "grace@example.com" },
                ]).execute();
            });

            const stored = String(await storedValue("journal"));

            await harness.adminExecute(
                "update voltis_live_qb_encrypted_members set journal = $1 where email = 'grace@example.com'",
                [stored]
            );

            const moved = await withConnection(
                async (connection) => await connection.from(members).where(members.email.eq("grace@example.com")).value(members.journal)
            );

            expect(moved).toBe("ada's entry");
        });
    });

    describe("key rotation", () => {
        liveTest("a row written before a rotation reads back under a manager carrying the old key", async () => {
            await withConnection(
                async (connection) => await connection.insert(members).values({ email: "a", journal: "written before" }).execute(),
                { appKey: PREVIOUS_KEY }
            );

            const readBack = await withConnection(
                async (connection) => await connection.from(members).value(members.journal),
                { appKey: CURRENT_KEY, previousKeys: [PREVIOUS_KEY] }
            );

            expect(readBack).toBe("written before");
        });

        liveTest("the same row is refused by a manager that never held the old key", async () => {
            await withConnection(
                async (connection) => await connection.insert(members).values({ email: "a", journal: "written before" }).execute(),
                { appKey: PREVIOUS_KEY }
            );

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(() => connection.from(members).value(members.journal)),
                { appKey: CURRENT_KEY }
            );

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
        });
    });

    describe("inside a transaction and through a stream", () => {
        liveTest("a write and its read-back inside one transaction agree, and the table still holds a token", async () => {
            const readBack = await withConnection(
                async (connection) => await connection.transaction(async (transaction) => {
                    await transaction.insert(members).values({ email: "a", journal: "inside" }).execute();

                    return await transaction.from(members).value(members.journal);
                })
            );

            expect(readBack).toBe("inside");
            expect(String(await storedValue("journal"))).not.toContain("inside");
        });

        liveTest("a streamed read decrypts row by row", async () => {
            const decrypted = await withConnection(async (connection) => {
                await connection.insert(members).values([
                    { email: "a", journal: "first" },
                    { email: "b", journal: "second" },
                ]).execute();

                const collected: (string | null)[] = [];

                for await (const row of connection.from(members).select(members.journal).stream({ batchSize: 1 }))
                {
                    collected.push(row.journal);
                }

                return collected;
            });

            expect(decrypted).toEqual(["first", "second"]);
        }, 15_000);
    });

    describe("without the Encryption module", () => {
        liveTest("an encrypted write reaches no table, and the row count is unchanged", async () => {
            const rejection = await withLiveManager(
                harness,
                { applicationName: APPLICATION_NAME, withEncryption: false },
                async (connection) => await FailureCapture.rejection(
                    () => connection.insert(members).values({ email: "a", journal: "the entry" }).execute()
                )
            );

            expect(rejection).toBeInstanceOf(Error);
            expect(await harness.adminExecute("select count(*)::int as total from voltis_live_qb_encrypted_members"))
                .toMatchObject({ rows: [{ total: 0 }] });
        });
    });
});
