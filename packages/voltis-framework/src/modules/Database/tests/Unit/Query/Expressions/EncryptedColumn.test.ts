import { describe, expect, test } from "bun:test";

import { EncryptedColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EncryptedColumn";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";

/**
 * The encrypted column's own refusals. The rule they all serve: the
 * database holds a token, so anything that would compare, order,
 * compute over or read that token as plaintext is refused at build
 * time rather than answering plausibly and wrongly. What remains is
 * exactly what ciphertext can honour — existence tests, projection,
 * and assignment of a value the boundary will encrypt.
 */

const dialect = new PostgresDialect();

/** The runtime surface, since the lens types the refused members `never`. */
const encryptedText = users.journal as never as Record<string, (...parameters: never[]) => unknown>;

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

describe("EncryptedColumn", () => {
    test("a declared encrypted column resolves to the encrypted class carrying its cipher facts", () => {
        expect(users.journal).toBeInstanceOf(EncryptedColumn);
        expect(users.journal.encryption).toEqual({ purpose: "database.column:users.journal", plaintextKind: "text" });
    });

    describe("comparison and ordering are refused", () => {
        test.each([
            ["eq", "x"],
            ["ne", "x"],
            ["in", ["x"]],
            ["notIn", ["x"]],
            ["isDistinctFrom", "x"],
            ["isNotDistinctFrom", "x"],
        ])("%s is refused — ciphertext is random per write, so the comparison could only match nothing", (member, argument) => {
            const error = captureQueryBuildError(() => encryptedText[member].call(users.journal, argument as never));

            expect(error.message).toContain("the encrypted column 'journal' of 'users' cannot be compared by value");
            expect(error.message).toContain("the database holds only ciphertext");
        });

        test.each([["asc"], ["desc"]])("%s is refused — ciphertext has no meaningful order", (member) => {
            const error = captureQueryBuildError(() => encryptedText[member].call(users.journal));

            expect(error.message).toContain("cannot order rows — ciphertext has no meaningful order");
            expect(error.message).toContain("order by another column");
        });

        test("the text operators are not on the column at all — the lens removes them rather than leaving them to throw", () => {
            for (const member of ["like", "ilike", "startsWith", "contains", "lower", "concat", "toTsVector"])
            {
                expect(encryptedText[member]).toBeUndefined();
            }
        });
    });

    describe("what an encrypted column CAN do", () => {
        test("isNull() and isNotNull() work — a token's presence says nothing about its plaintext", () => {
            expect(users.journal.isNull().node).toMatchObject({ kind: "unary", operator: "is null" });
            expect(users.journal.isNotNull().node).toMatchObject({ operator: "is not null" });
        });

        test("as() names it in a projection, where the assembler decrypts the cell", () => {
            expect(users.journal.as("note").$as).toBe("note");
        });
    });

    describe("splicing is refused", () => {
        test("interpolating the column into a template refuses, naming what the template path cannot do", () => {
            const sink: SpliceSink = { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };
            const error = captureQueryBuildError(() => users.journal[SPLICE_INTO](sink, dialect));

            expect(error.message).toContain("cannot be spliced into a tagged template or sql fragment");
            expect(error.message).toContain("the template binds as written and never encrypts");
        });
    });

    describe("assignment — the one route a plaintext may take", () => {
        test("a plain value binds carrying the column's cipher facts, for the boundary to encrypt", () => {
            expect(Expression.valueNodeFor(users.journal, "a secret")).toEqual({
                kind: "bind",
                value: "a secret",
                castTo: null,
                encryption: { purpose: "database.column:users.journal", plaintextKind: "text" },
            });
        });

        test("null assigns as a plain SQL NULL, with NO cipher facts — there is nothing to encrypt", () => {
            expect(Expression.valueNodeFor(users.journal, null)).toEqual({ kind: "bind", value: null, castTo: null });
        });

        test("a value of the wrong plaintext kind is refused, naming the kind the column takes", () => {
            const error = captureQueryBuildError(() => Expression.valueNodeFor(users.journal, 5));

            expect(error.message).toContain("takes a string — received number");
        });

        test("a JSON-kind column takes a document, and carries its explicit purpose", () => {
            expect(Expression.valueNodeFor(users.profile, { bio: "hello" })).toMatchObject({
                value: { bio: "hello" },
                encryption: { purpose: "users.profile", plaintextKind: "json" },
            });
        });

        test("excluded() of the SAME column is accepted — the upsert copies the token the insert already encrypted", () => {
            expect(Expression.valueNodeFor(users.journal, excluded(users.journal))).toEqual({ kind: "excluded", column: "journal" });
        });

        test.each([
            ["excluded() of another encrypted column", (): unknown => Expression.valueNodeFor(users.journal, excluded(users.profile))],
            ["excluded() of a plaintext column", (): unknown => Expression.valueNodeFor(users.journal, excluded(users.email))],
            ["any other expression", (): unknown => Expression.valueNodeFor(users.journal, users.email)],
        ])("%s is refused — it would store whatever the database computed, in the clear", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("takes a plain value, encrypted before it is bound, or excluded() of the same column");
        });
    });

    describe("the refusals travel with the value — excluded() of the column and a single() selecting it", () => {
        const carried = excluded(users.journal) as never as Record<string, (...parameters: never[]) => unknown>;

        test.each([
            ["eq", (): unknown => carried["eq"]?.("secret" as never)],
            ["ne", (): unknown => carried["ne"]?.("secret" as never)],
            ["in", (): unknown => carried["in"]?.(["secret"] as never)],
            ["notIn", (): unknown => carried["notIn"]?.(["secret"] as never)],
            ["isDistinctFrom", (): unknown => carried["isDistinctFrom"]?.("secret" as never)],
            ["isNotDistinctFrom", (): unknown => carried["isNotDistinctFrom"]?.("secret" as never)],
        ])("Regression: %s() on excluded() of an encrypted column is refused in the column's own words — it used to bind the plaintext comparand in the clear beside a token it could never equal", (_member, work) => {
            expect(captureQueryBuildError(work).message).toContain(
                "excluded() of the encrypted column 'journal' cannot be compared by value — the database holds only ciphertext, so the " +
                "comparison would match nothing and the plaintext would cross the wire in the clear"
            );
        });

        test.each([
            ["asc", (): unknown => carried["asc"]?.()],
            ["desc", (): unknown => carried["desc"]?.()],
        ])("%s() on excluded() of an encrypted column is refused as an ordering over ciphertext", (_member, work) => {
            expect(captureQueryBuildError(work).message).toContain("excluded() of the encrypted column 'journal' cannot order rows");
        });

        test("Regression: a single() selecting an encrypted column refuses its own comparison and ordering members, not only its use as a comparand", () => {
            const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
            const selected = builders.from(users).select(users.journal).single() as never as Record<string, (...parameters: never[]) => unknown>;

            expect(captureQueryBuildError(() => selected["eq"]?.("secret" as never)).message)
                .toContain("a single-column query selecting an encrypted column cannot be compared by value");
            expect(captureQueryBuildError(() => selected["asc"]?.()).message)
                .toContain("a single-column query selecting an encrypted column cannot order rows");
        });

        test("the null tests and as() stay — a token's presence says nothing about its plaintext, and a name is not a comparison", () => {
            expect(excluded(users.journal).isNull().node).toMatchObject({ kind: "unary", operator: "is null" });
            expect(excluded(users.journal).isNotNull().node).toMatchObject({ kind: "unary", operator: "is not null" });
            expect(excluded(users.journal).as("proposed").$as).toBe("proposed");
        });

        test("excluded() of a PLAINTEXT column keeps every comparison — the refusal follows the family, not the helper", () => {
            expect(excluded(users.email).eq("ada@example.com").node).toMatchObject({ kind: "binary", operator: "=" });
            expect(excluded(users.email).asc().node).toMatchObject({ kind: "order_item", direction: "asc" });
        });
    });

    describe("a column built without cipher facts", () => {
        test("fails loud at CONSTRUCTION, so no such column ever reaches an assignment", () => {
            const buildFactless = (): EncryptedColumn<string, string, never, string> => new EncryptedColumn(
                { tableAlias: "users", propertyName: "journal", columnName: "journal" },
                {
                    node: { kind: "column", table: "users", column: "journal", property: "journal" },
                    referencedAliases: ["users"],
                    family: users.journal.family,
                    decode: users.journal.decode,
                    isNeverNull: false,
                    defaultKey: null,
                }
            );

            expect(captureQueryBuildError(buildFactless).message)
                .toContain("the encrypted column 'journal' of 'users' was built without its cipher facts");
        });
    });
});
