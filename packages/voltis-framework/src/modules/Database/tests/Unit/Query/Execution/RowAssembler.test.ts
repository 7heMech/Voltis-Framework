import { describe, expect, test } from "bun:test";

import { ColumnCipher } from "#voltis/modules/Database/Query/Execution/ColumnCipher";
import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedPlaintextKind } from "#voltis/modules/Database/Types/ColumnEncryption";
import { ProjectionMap } from "#voltis/modules/Database/Query/Execution/ProjectionMap";
import { ProjectionShape } from "#voltis/modules/Database/Query/Execution/Types/ProjectionShape";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { RowAssembler } from "#voltis/modules/Database/Query/Execution/RowAssembler";
import { RowDecoder } from "#voltis/modules/Database/Query/Execution/RowDecoder";
import { UnrepresentableNumericValueError } from "#voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { withEncryption } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { ColumnEncryption } from "#voltis/modules/Database/Types/ColumnEncryption";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { ProjectionEntry } from "#voltis/modules/Database/Query/Execution/Types/ProjectionEntry";
import type { ProjectionSource } from "#voltis/modules/Database/Query/Execution/Types/ProjectionSource";

/**
 * The driver's flat rows into the shapes a caller asked for. Two rules
 * do the work: a cell lands on its OUTPUT PATH after its declared
 * decode, and a source an outer join left unmatched becomes `null` as
 * a whole rather than a row of nulls — which is what makes
 * `row.team === null` a meaningful test.
 *
 * Decryption happens here too, driven by the cipher facts a projection
 * entry carries, so every read shape that assembles rows decrypts by
 * construction and none can hand back a token.
 */

const TEXT_CIPHER: ColumnEncryption = { purpose: "test.journal", plaintextKind: EncryptedPlaintextKind.Text };
const JSON_CIPHER: ColumnEncryption = { purpose: "test.profile", plaintextKind: EncryptedPlaintextKind.Json };

function entry(overrides: Partial<ProjectionEntry> & { readonly alias: string; readonly path: readonly string[] }): ProjectionEntry
{
    return {
        family: ColumnFamily.Text,
        decode: DeclaredDecode.None,
        hidden: false,
        ...overrides,
    };
}

function flatProjection(entries: readonly ProjectionEntry[]): ProjectionMap
{
    return new ProjectionMap(ProjectionShape.Flat, entries, []);
}

function nestedProjection(entries: readonly ProjectionEntry[], sources: readonly ProjectionSource[]): ProjectionMap
{
    return new ProjectionMap(ProjectionShape.Nested, entries, sources);
}

function resultOf(rows: readonly DatabaseRow[]): DriverQueryResult
{
    return { rows, affectedCount: null, columnNames: Object.keys(rows[0] ?? {}) };
}

/** An assembler over a cipher whose container has no Encryption module — nothing encrypted may be assembled through it. */
function plainAssembler(): RowAssembler
{
    return new RowAssembler(new RowDecoder(), new ColumnCipher(createTestServiceContainer()));
}

/** An assembler whose cipher can really decrypt, for the encrypted-cell cases. */
function encryptingAssembler(): { readonly assembler: RowAssembler; readonly cipher: ColumnCipher }
{
    const cipher = new ColumnCipher(withEncryption(createTestServiceContainer()));

    return { assembler: new RowAssembler(new RowDecoder(), cipher), cipher };
}

async function captureRejection(work: () => Promise<unknown>): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown as Error;
    }

    throw new Error("expected the assembly to reject, but it resolved");
}

describe("RowAssembler", () => {
    describe("paths", () => {
        test("a flat projection keys each cell by its single path segment", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["email"] }), entry({ alias: "c1", path: ["plan"] })]);

            expect(await plainAssembler().assemble(resultOf([{ c0: "ada", c1: "free" }]), projection))
                .toEqual([{ email: "ada", plan: "free" }]);
        });

        test("a nested projection builds one branch per source alias", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["users", "email"] }), entry({ alias: "c1", path: ["teams", "name"] })],
                [
                    { alias: "users", nullable: false, keyAliases: ["c0"] },
                    { alias: "teams", nullable: false, keyAliases: ["c1"] },
                ]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: "ada", c1: "core" }]), projection))
                .toEqual([{ users: { email: "ada" }, teams: { name: "core" } }]);
        });

        test("each cell passes through its DECLARED decode on the way to its path", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["total"], decode: DeclaredDecode.Number })]);

            expect(await plainAssembler().assemble(resultOf([{ c0: "7" }]), projection)).toEqual([{ total: 7 }]);
        });

        test("Regression: a vector entry's declared dimension count reaches the decoder — a cell of another width fails the row instead of landing under a lying type", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["embedding"], decode: DeclaredDecode.Vector, dimensions: 3 })]);

            expect(await plainAssembler().assemble(resultOf([{ c0: "[1,2,3]" }]), projection)).toEqual([{ embedding: [1, 2, 3] }]);

            const rejection = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "[1,2]" }]), projection));

            expect(rejection).toBeInstanceOf(UnrepresentableNumericValueError);
            expect(rejection.message).toContain("declared 'vector(3)' decode");

            const single = await captureRejection(() => plainAssembler().assembleCell("[1,2,3,4]", projection.entries[0]));

            expect(single).toBeInstanceOf(UnrepresentableNumericValueError);
        });

        test("hidden entries are stripped — a keyset ordering value never reaches the caller's row", async () => {
            const projection = flatProjection([
                entry({ alias: "c0", path: ["email"] }),
                entry({ alias: "voltis_keyset_0", path: ["voltis_keyset_0"], hidden: true }),
            ]);

            expect(await plainAssembler().assemble(resultOf([{ c0: "ada", voltis_keyset_0: "x" }]), projection))
                .toEqual([{ email: "ada" }]);
        });

        test("a row the driver never sent the cell for fails loud rather than reading undefined", async () => {
            const projection = flatProjection([entry({ alias: "c9", path: ["email"] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "ada" }]), projection));

            expect(error).toBeInstanceOf(QueryBuildError);
            expect(error.message).toContain("the driver row carries no cell 'c9' — the projection and the statement disagree");
        });

        test("an INHERITED key is treated as missing — the lookup reads own properties only", async () => {
            const projection = flatProjection([entry({ alias: "constructor", path: ["email"] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "ada" }]), projection));

            expect(error.message).toContain("the driver row carries no cell 'constructor'");
        });

        test("two visible entries on one path are refused BEFORE any row is built", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["email"] }), entry({ alias: "c1", path: ["email"] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "a", c1: "b" }]), projection));

            expect(error.message).toContain("the projection lands two cells on 'email' — alias one of them");
        });

        test("an entry with an EMPTY path is refused", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: [] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "a" }]), projection));

            expect(error.message).toContain("a projected cell needs an output path");
        });

        test("Regression: a '__proto__' path segment is refused rather than silently losing the cell", async () => {
            // Assigned on a plain object that key sets the prototype
            // instead of a property, so the cell would vanish while the
            // row type still claimed it was there.
            const projection = flatProjection([entry({ alias: "c0", path: ["__proto__"] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "a" }]), projection));

            expect(error.message).toContain("the projection lands a cell on '__proto__'");
            expect(error.message).toContain("sets a row's prototype rather than a property");
        });

        test("a NESTED '__proto__' segment is refused too", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["users", "__proto__"] })]);
            const error = await captureRejection(() => plainAssembler().assemble(resultOf([{ c0: "a" }]), projection));

            expect(error.message).toContain("the projection lands a cell on 'users.__proto__'");
        });

        test("'constructor' is a legal path segment — it lands as an ordinary own property", async () => {
            const projection = flatProjection([entry({ alias: "c0", path: ["constructor"] })]);
            const [row] = await plainAssembler().assemble(resultOf([{ c0: "a" }]), projection);

            expect(Object.hasOwn(row, "constructor")).toBe(true);
        });
    });

    describe("the nested-null rule", () => {
        test("a NULLABLE source whose key cells are all NULL becomes null as a whole", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["users", "email"] }), entry({ alias: "c1", path: ["teams", "name"] })],
                [
                    { alias: "users", nullable: false, keyAliases: ["c0"] },
                    { alias: "teams", nullable: true, keyAliases: ["c1"] },
                ]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: "ada", c1: null }]), projection))
                .toEqual([{ users: { email: "ada" }, teams: null }]);
        });

        test("a nullable source with SOME key cell present stays a row", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["teams", "id"] }), entry({ alias: "c1", path: ["teams", "name"] })],
                [{ alias: "teams", nullable: true, keyAliases: ["c0", "c1"] }]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: 1, c1: null }]), projection))
                .toEqual([{ teams: { id: 1, name: null } }]);
        });

        test("a NON-nullable source is never nulled, however many of its cells are NULL", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["teams", "name"] })],
                [{ alias: "teams", nullable: false, keyAliases: ["c0"] }]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: null }]), projection))
                .toEqual([{ teams: { name: null } }]);
        });

        test("a nullable source with NO key aliases is never nulled — there is nothing to judge absence by", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["notes", "body"] })],
                [{ alias: "notes", nullable: true, keyAliases: [] }]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: null }]), projection))
                .toEqual([{ notes: { body: null } }]);
        });

        test("the rule applies per ROW, not per result", async () => {
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["teams", "name"] })],
                [{ alias: "teams", nullable: true, keyAliases: ["c0"] }]
            );

            expect(await plainAssembler().assemble(resultOf([{ c0: "core" }, { c0: null }]), projection))
                .toEqual([{ teams: { name: "core" } }, { teams: null }]);
        });
    });

    describe("decryption", () => {
        test("a text cell is decrypted in place, so the row carries the plaintext", async () => {
            const { assembler, cipher } = encryptingAssembler();
            const token = await cipher.encryptMarkedBinds({
                text: "$1",
                parameters: ["a secret"],
                encryptedParameters: [{ index: 1, encryption: TEXT_CIPHER }],
            });
            const projection = flatProjection([entry({ alias: "c0", path: ["journal"], encryption: TEXT_CIPHER })]);

            expect(await assembler.assemble(resultOf([{ c0: token.parameters[0] }]), projection))
                .toEqual([{ journal: "a secret" }]);
        });

        test("a JSON cell is decrypted and parsed back into its document", async () => {
            const { assembler, cipher } = encryptingAssembler();
            const token = await cipher.encryptMarkedBinds({
                text: "$1",
                parameters: [{ bio: "hello" }],
                encryptedParameters: [{ index: 1, encryption: JSON_CIPHER }],
            });
            const projection = flatProjection([entry({ alias: "c0", path: ["profile"], encryption: JSON_CIPHER })]);

            expect(await assembler.assemble(resultOf([{ c0: token.parameters[0] }]), projection))
                .toEqual([{ profile: { bio: "hello" } }]);
        });

        test("a NULL cell is left alone — there was never a token to decrypt", async () => {
            const { assembler } = encryptingAssembler();
            const projection = flatProjection([entry({ alias: "c0", path: ["journal"], encryption: TEXT_CIPHER })]);

            expect(await assembler.assemble(resultOf([{ c0: null }]), projection)).toEqual([{ journal: null }]);
        });

        test("a cell inside a source the join NULLED is skipped without touching the cipher", async () => {
            const { assembler } = encryptingAssembler();
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["teams", "journal"], encryption: TEXT_CIPHER })],
                [{ alias: "teams", nullable: true, keyAliases: ["c0"] }]
            );

            expect(await assembler.assemble(resultOf([{ c0: null }]), projection)).toEqual([{ teams: null }]);
        });

        test("a token that does not decrypt names the column PATH and carries a cause, but never the cell", async () => {
            const { assembler } = encryptingAssembler();
            const projection = nestedProjection(
                [entry({ alias: "c0", path: ["team", "journal"], encryption: TEXT_CIPHER })],
                [{ alias: "team", nullable: false, keyAliases: ["c0"] }]
            );
            const error = await captureRejection(() => assembler.assemble(resultOf([{ c0: "not-a-token" }]), projection));

            expect(error).toBeInstanceOf(ColumnDecryptionError);
            expect(error.message).toContain("team.journal");
            expect(error.message).not.toContain("not-a-token");
        });

        test("a projection with NO encrypted entry never resolves the Encryption module at all", async () => {
            // The container here has none, so reaching for one would
            // throw rather than pass.
            const projection = flatProjection([entry({ alias: "c0", path: ["email"] })]);

            expect(await plainAssembler().assemble(resultOf([{ c0: "ada" }]), projection)).toEqual([{ email: "ada" }]);
        });
    });

    describe("assembleCell()", () => {
        test("decodes a single cell under its entry's decode", async () => {
            expect(await plainAssembler().assembleCell("7", entry({ alias: "c0", path: ["total"], decode: DeclaredDecode.Number })))
                .toBe(7);
        });

        test("decrypts when the entry carries cipher facts", async () => {
            const { assembler, cipher } = encryptingAssembler();
            const token = await cipher.encryptMarkedBinds({
                text: "$1",
                parameters: ["a secret"],
                encryptedParameters: [{ index: 1, encryption: TEXT_CIPHER }],
            });

            expect(await assembler.assembleCell(token.parameters[0], entry({ alias: "c0", path: ["journal"], encryption: TEXT_CIPHER })))
                .toBe("a secret");
        });

        test("passes a plain cell through when the entry declares neither", async () => {
            expect(await plainAssembler().assembleCell("ada", entry({ alias: "c0", path: ["email"] }))).toBe("ada");
        });
    });

    describe("decodeCell()", () => {
        test("is the route for a cell with no projection entry behind it — a count, a plan", () => {
            expect(plainAssembler().decodeCell("7", DeclaredDecode.Number)).toBe(7);
        });
    });
});
