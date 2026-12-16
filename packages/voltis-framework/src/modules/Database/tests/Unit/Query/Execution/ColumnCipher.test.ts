import { describe, expect, test } from "bun:test";

import { ColumnCipher } from "#voltis/modules/Database/Query/Execution/ColumnCipher";
import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { EncryptedPlaintextKind } from "#voltis/modules/Database/Types/ColumnEncryption";
import { LockStrength } from "#voltis/modules/Database/Types/LockStrength";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { withEncryption } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { ColumnEncryption } from "#voltis/modules/Database/Types/ColumnEncryption";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { MakeEncryptionManagerOverrides } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * The two crossings of an encrypted column's value, and only that
 * value.
 *
 * OUT, the marks the grammar left are the whole instruction: the
 * named positions become tokens and everything else — the text, the
 * other binds, the statement's own facts — travels untouched. The
 * marks are then CONSUMED, which is what stops a second pass over the
 * same statement encrypting a token as if it were plaintext.
 *
 * IN, a cell is decrypted under its own column's purpose, so a token
 * lifted from one column cannot be read as another's, and a failure
 * names the column PATH and never the cell — neither the ciphertext
 * nor any plaintext may reach a message.
 */

const TEXT_ENCRYPTION: ColumnEncryption = {
    purpose: "database.column:users.journal",
    plaintextKind: EncryptedPlaintextKind.Text,
};

const JSON_ENCRYPTION: ColumnEncryption = {
    purpose: "database.column:users.profile",
    plaintextKind: EncryptedPlaintextKind.Json,
};

const OTHER_COLUMN_ENCRYPTION: ColumnEncryption = {
    purpose: "database.column:teams.journal",
    plaintextKind: EncryptedPlaintextKind.Text,
};

function cipherWithEncryption(overrides: MakeEncryptionManagerOverrides = {}): ColumnCipher
{
    return new ColumnCipher(withEncryption(createTestServiceContainer(), overrides));
}

/** The same registration the framework module makes, over a manager the test itself holds. */
function containerWithManager(manager: EncryptionManager): ServiceContainer
{
    const container = createTestServiceContainer();

    container.registerFrameworkSingleton(EncryptionManager as never, manager as never, "EncryptionManager");

    return container;
}

function statementWithMarks(
    parameters: readonly DatabaseValue[],
    marks: readonly { readonly index: number; readonly encryption: ColumnEncryption }[]
): CompiledStatement
{
    return {
        text: "insert into \"users\" (\"email\", \"journal\") values ($1, $2)",
        parameters,
        encryptedParameters: marks,
    };
}

/** Reads a token back the way the assembler would, so a round trip is proven end to end. */
async function decryptToken(cipher: ColumnCipher, token: DatabaseValue, encryption: ColumnEncryption): Promise<DatabaseValue>
{
    return await cipher.decryptCell(token, encryption, "users.journal");
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

describe("ColumnCipher", () => {
    describe("encryptMarkedBinds() — what the driver receives", () => {
        test("a statement with no marks comes back as the SAME object, and no lockbox is resolved", async () => {
            // The container holds no Encryption module: resolving one
            // would fail, so the identity check doubles as proof that
            // nothing was resolved.
            const cipher = new ColumnCipher(createTestServiceContainer());
            const statement: CompiledStatement = { text: "select 1", parameters: [] };

            expect(await cipher.encryptMarkedBinds(statement)).toBe(statement);
        });

        test("an empty mark list is the same — a statement that declares no encrypted bind is not copied", async () => {
            const cipher = new ColumnCipher(createTestServiceContainer());
            const statement: CompiledStatement = { text: "select 1", parameters: [], encryptedParameters: [] };

            expect(await cipher.encryptMarkedBinds(statement)).toBe(statement);
        });

        test("the marked position becomes a token that reads back as its plaintext, and the other binds are untouched", async () => {
            const cipher = cipherWithEncryption();
            const encrypted = await cipher.encryptMarkedBinds(
                statementWithMarks(["ada@example.com", "the journal entry"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            );

            expect(encrypted.parameters[0]).toBe("ada@example.com");
            expect(encrypted.parameters[1]).not.toBe("the journal entry");
            expect(await decryptToken(cipher, encrypted.parameters[1], TEXT_ENCRYPTION)).toBe("the journal entry");
        });

        test("the text is never rewritten — encryption changes values, never the statement", async () => {
            const cipher = cipherWithEncryption();
            const statement = statementWithMarks(["a", "b"], [{ index: 2, encryption: TEXT_ENCRYPTION }]);

            expect((await cipher.encryptMarkedBinds(statement)).text).toBe(statement.text);
        });

        test("the marks are DROPPED, so a second pass cannot encrypt a token as if it were plaintext", async () => {
            const cipher = cipherWithEncryption();
            const once = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", "the journal entry"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            );
            const twice = await cipher.encryptMarkedBinds(once);

            expect(twice).toBe(once);
            expect(await decryptToken(cipher, twice.parameters[1], TEXT_ENCRYPTION)).toBe("the journal entry");
        });

        test("the statement's own facts ride the copy — the lock and the session-dirtying flag reach the driver intact", async () => {
            const cipher = cipherWithEncryption();
            const encrypted = await cipher.encryptMarkedBinds({
                text: "update \"users\" set \"journal\" = $1",
                parameters: ["secret"],
                encryptedParameters: [{ index: 1, encryption: TEXT_ENCRYPTION }],
                dirtiesSessionState: true,
                declaredLock: { strength: LockStrength.Update },
            });

            expect(encrypted.dirtiesSessionState).toBe(true);
            expect(encrypted.declaredLock).toEqual({ strength: LockStrength.Update });
        });

        test("a null plaintext stays SQL NULL — there is nothing to encrypt, and a token would not be null", async () => {
            const cipher = cipherWithEncryption();
            const encrypted = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", null], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            );

            expect(encrypted.parameters[1]).toBeNull();
        });

        test("a JSON column's document is serialised before encryption and parsed back on the way in", async () => {
            const cipher = cipherWithEncryption();
            const document = { age: 41, tags: ["a", "b"] };
            const encrypted = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", document as unknown as DatabaseValue], [{ index: 2, encryption: JSON_ENCRYPTION }])
            );

            expect(typeof encrypted.parameters[1]).toBe("string");
            expect(await cipher.decryptCell(encrypted.parameters[1], JSON_ENCRYPTION, "users.profile")).toEqual(document);
        });

        test("a text column refuses a non-string plaintext by name, before anything is encrypted", async () => {
            const cipher = cipherWithEncryption();
            const rejection = await captureRejection(() => cipher.encryptMarkedBinds(
                statementWithMarks(["a", 42], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ));

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("an encrypted text column binds a string — received number");
        });

        test.each([
            ["a position below the first bind", 0],
            ["a position past the last bind", 3],
        ])("%s is refused — the marks and the parameters disagree, and guessing is not an option", async (_label, index) => {
            const cipher = cipherWithEncryption();
            const rejection = await captureRejection(() => cipher.encryptMarkedBinds(
                statementWithMarks(["a", "b"], [{ index, encryption: TEXT_ENCRYPTION }])
            ));

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("the marks and the parameters disagree");
        });

        test("two columns' marks go through two different purposes — a token from one never reads as the other's", async () => {
            const cipher = cipherWithEncryption();
            const encrypted = await cipher.encryptMarkedBinds({
                text: "insert into \"users\" (\"journal\", \"other\") values ($1, $2)",
                parameters: ["mine", "theirs"],
                encryptedParameters: [
                    { index: 1, encryption: TEXT_ENCRYPTION },
                    { index: 2, encryption: OTHER_COLUMN_ENCRYPTION },
                ],
            });

            expect(await decryptToken(cipher, encrypted.parameters[0], TEXT_ENCRYPTION)).toBe("mine");
            expect(await captureRejection(() => decryptToken(cipher, encrypted.parameters[0], OTHER_COLUMN_ENCRYPTION)))
                .toBeInstanceOf(ColumnDecryptionError);
        });
    });

    describe("decryptCell() — what a row hands back", () => {
        test("a null cell stays null — an absent value was never encrypted", async () => {
            const cipher = new ColumnCipher(createTestServiceContainer());

            expect(await cipher.decryptCell(null, TEXT_ENCRYPTION, "users.journal")).toBeNull();
        });

        test.each([
            ["a number", 42],
            ["a boolean", true],
            ["a document", { id: 1 } as unknown as DatabaseValue],
        ])("%s in the cell was never written through this column's cipher, and is refused without a cause", async (_label, cell) => {
            const cipher = cipherWithEncryption();
            const rejection = await captureRejection(
                () => cipher.decryptCell(cell as DatabaseValue, TEXT_ENCRYPTION, "users.journal")
            );

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as ColumnDecryptionError).cause).toBeUndefined();
        });

        test("a token that does not decrypt fails naming the column PATH, carrying the cipher's failure as cause and no cell text", async () => {
            const cipher = cipherWithEncryption();
            const token = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", "the journal entry"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ).then((statement) => statement.parameters[1] as string);
            const tampered = `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "BB" : "AA"}`;

            const rejection = await captureRejection(() => cipher.decryptCell(tampered, TEXT_ENCRYPTION, "team.journal"));

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as ColumnDecryptionError).message).toContain("team.journal");
            expect((rejection as ColumnDecryptionError).message).not.toContain(tampered);
            expect((rejection as ColumnDecryptionError).message).not.toContain("the journal entry");
            expect((rejection as ColumnDecryptionError).cause).toBeDefined();
        });

        test("Regression: a token written for the table literally named `tenant.users` is refused as a cell of `users` in the schema `tenant` — a dot in a name no longer collides the two purposes", async () => {
            // With the purposes derived by bare-dot joining, the two
            // columns shared one purpose and a stored ciphertext could
            // be copied between them without the key.
            const cipher = cipherWithEncryption();
            const dottedTable = text().encrypted().encryptionFor({ schemaName: null, tableName: "tenant.users" }, "secret");
            const qualified = text().encrypted().encryptionFor({ schemaName: "tenant", tableName: "users" }, "secret");
            const token = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", "the secret"], [{ index: 2, encryption: dottedTable }])
            ).then((statement) => statement.parameters[1] as string);

            expect(await cipher.decryptCell(token, dottedTable, "tenant.users.secret")).toBe("the secret");

            const rejection = await captureRejection(() => cipher.decryptCell(token, qualified, "users.secret"));

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as ColumnDecryptionError).message).toContain("users.secret");
            expect((rejection as ColumnDecryptionError).message).not.toContain("the secret");
        });

        test("a JSON plaintext is parsed prototype-safe: a planted key is stripped rather than making the row unreadable", async () => {
            // Written as raw JSON text, because an object literal with a
            // `__proto__` key sets the prototype instead of carrying the
            // own property a planted document would.
            const manager = makeEncryptionManager();
            const cipher = new ColumnCipher(containerWithManager(manager));
            const plantedToken = await manager.forPurpose(JSON_ENCRYPTION.purpose)
                .encrypt("{\"age\":41,\"__proto__\":{\"polluted\":true}}");
            const decrypted = await cipher.decryptCell(plantedToken, JSON_ENCRYPTION, "users.profile") as Record<string, unknown>;

            expect(decrypted["age"]).toBe(41);
            expect(Object.prototype.hasOwnProperty.call(decrypted, "__proto__")).toBe(false);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });

        test("a JSON column whose plaintext is not JSON fails as a decryption error carrying the parse failure", async () => {
            const cipher = cipherWithEncryption();
            const textToken = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", "plain text, not a document"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ).then((statement) => statement.parameters[1] as string);

            // The same purpose, read as the other kind: the token
            // decrypts and the plaintext is then not a document.
            const rejection = await captureRejection(() => cipher.decryptCell(
                textToken,
                { purpose: TEXT_ENCRYPTION.purpose, plaintextKind: EncryptedPlaintextKind.Json },
                "users.profile"
            ));

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as ColumnDecryptionError).cause).toBeDefined();
        });

        test("a token minted before a key rotation still reads under a manager that carries the old key", async () => {
            const previousKey = `base64:${Buffer.alloc(32, 0x11).toString("base64")}`;
            const currentKey = `base64:${Buffer.alloc(32, 0x22).toString("base64")}`;
            const beforeRotation = cipherWithEncryption({ appKey: previousKey });
            const afterRotation = cipherWithEncryption({ appKey: currentKey, previousKeys: [previousKey] });
            const token = await beforeRotation.encryptMarkedBinds(
                statementWithMarks(["a", "written before the rotation"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ).then((statement) => statement.parameters[1]);

            expect(await decryptToken(afterRotation, token, TEXT_ENCRYPTION)).toBe("written before the rotation");
        });
    });

    describe("resolving the Encryption module", () => {
        test("a container without it fails LOUD at the first encrypted value, never silently writing plaintext", async () => {
            const cipher = new ColumnCipher(createTestServiceContainer());
            const rejection = await captureRejection(() => cipher.encryptMarkedBinds(
                statementWithMarks(["a", "secret"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ));

            expect(rejection).toBeInstanceOf(Error);
        });

        test("a failed resolution is not memoised — a container that gains the module afterwards works", async () => {
            const container = createTestServiceContainer();
            const cipher = new ColumnCipher(container);

            await captureRejection(() => cipher.encryptMarkedBinds(
                statementWithMarks(["a", "secret"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            ));

            withEncryption(container);

            const encrypted = await cipher.encryptMarkedBinds(
                statementWithMarks(["a", "secret"], [{ index: 2, encryption: TEXT_ENCRYPTION }])
            );

            expect(await decryptToken(cipher, encrypted.parameters[1], TEXT_ENCRYPTION)).toBe("secret");
        });
    });
});
