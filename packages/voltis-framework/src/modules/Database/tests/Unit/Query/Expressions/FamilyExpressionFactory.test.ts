import { describe, expect, test } from "bun:test";

import { ArrayExpression } from "@voltis/modules/Database/Query/Expressions/ArrayExpression";
import { BinaryDataExpression } from "@voltis/modules/Database/Query/Expressions/BinaryDataExpression";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EnumExpression } from "@voltis/modules/Database/Query/Expressions/EnumExpression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { JsonExpression } from "@voltis/modules/Database/Query/Expressions/JsonExpression";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import { TextExpression } from "@voltis/modules/Database/Query/Expressions/TextExpression";
import { TsVectorExpression } from "@voltis/modules/Database/Query/Expressions/TsVectorExpression";
import { VectorExpression } from "@voltis/modules/Database/Query/Expressions/VectorExpression";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The factory every DERIVED value goes through — a coalesce, a cast, a
 * case arm. Two rules: the family literal decides the class (never a
 * class name), and `requireUnencrypted` runs over EVERY argument
 * before a family source is chosen, because each n-ary helper picks
 * only one argument as its source.
 */

function partsFor(family: ColumnFamily): ExpressionParts
{
    return {
        node: { kind: "bind", value: 1, castTo: null },
        referencedAliases: [],
        family,
        decode: DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: null,
    };
}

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

describe("FamilyExpressionFactory", () => {
    describe("create() dispatches on the family literal", () => {
        test.each([
            ["numeric", NumericExpression],
            ["text", TextExpression],
            ["boolean", BooleanExpression],
            ["temporal", TemporalExpression],
            ["jsonb", JsonExpression],
            ["binary", BinaryDataExpression],
            ["array", ArrayExpression],
            ["vector", VectorExpression],
            ["fulltext", TsVectorExpression],
        ])("the %s family builds its own class", (family, expressionClass) => {
            expect(FamilyExpressionFactory.create(family as ColumnFamily, partsFor(family as ColumnFamily))).toBeInstanceOf(expressionClass);
        });

        test("the opaque family builds the base expression — no family operators to offer", () => {
            const built = FamilyExpressionFactory.create(ColumnFamily.Opaque, partsFor(ColumnFamily.Opaque));

            expect(built).toBeInstanceOf(Expression);
            expect(built).not.toBeInstanceOf(TextExpression);
        });

        test("the enum family is refused without a type — a cast needs the type name to emit", () => {
            const error = captureQueryBuildError(() => FamilyExpressionFactory.create(ColumnFamily.Enum, partsFor(ColumnFamily.Enum)));

            expect(error.message).toContain("an enum-typed derived value needs its enum type");
            expect(error.message).toContain("derive it from an enum column or cast to an enum declaration");
        });

        test("the encrypted family is refused — a derived value over ciphertext computes on the token", () => {
            const error = captureQueryBuildError(() => FamilyExpressionFactory.create(ColumnFamily.Encrypted, partsFor(ColumnFamily.Encrypted)));

            expect(error.message).toContain("a derived expression cannot take an encrypted column's value");
            expect(error.message).toContain("a plaintext bound beside it would cross the wire in the clear");
        });

        test("an unknown family is refused, naming it", () => {
            expect(captureQueryBuildError(() => FamilyExpressionFactory.create("nonsense" as ColumnFamily, partsFor(ColumnFamily.Text))).message)
                .toContain("unknown column family 'nonsense'");
        });
    });

    describe("deriveFrom() carries the facts the family literal cannot say", () => {
        test("an enum source carries its type identity onto the derived value", () => {
            const derived = FamilyExpressionFactory.deriveFrom(users.plan as never, partsFor(ColumnFamily.Enum));

            expect(derived).toBeInstanceOf(EnumExpression);
            expect((derived as EnumExpression<string, string>).enumType).toEqual({ typeName: "plan", schemaName: null });
        });

        test("a temporal source carries its kind, so the derived value's ordering casts back correctly", () => {
            const derived = FamilyExpressionFactory.deriveFrom(users.createdAt as never, partsFor(ColumnFamily.Temporal));

            expect((derived as TemporalExpression<unknown, string>).temporalKind).toBe(TemporalKind.Instant);
        });

        test("a vector source carries its declared dimensions", () => {
            const derived = FamilyExpressionFactory.deriveFrom(users.embedding as never, partsFor(ColumnFamily.Vector));

            expect((derived as VectorExpression<readonly number[], string>).declaredDimensions).toBe(3);
        });

        test("a full-text source carries its configuration", () => {
            const derived = FamilyExpressionFactory.deriveFrom(users.search as never, partsFor(ColumnFamily.Fulltext));

            expect((derived as TsVectorExpression<string, string>).configuration).toBe("english");
        });

        test("a text source with no extra facts falls through to create()", () => {
            expect(FamilyExpressionFactory.deriveFrom(users.email as never, partsFor(ColumnFamily.Text))).toBeInstanceOf(TextExpression);
        });
    });

    describe("requireUnencrypted() judges EVERY candidate", () => {
        test("plain values and plaintext expressions pass", () => {
            expect(() => FamilyExpressionFactory.requireUnencrypted("verb()", [users.email, "x", 5, null])).not.toThrow();
        });

        test("an encrypted expression in ANY position is refused, naming the verb and the column", () => {
            const error = captureQueryBuildError(() => FamilyExpressionFactory.requireUnencrypted("verb()", [users.email, users.journal]));

            expect(error.message).toContain("verb() cannot take the encrypted column 'journal' of 'users'");
        });

        test("the first position is judged like any other", () => {
            expect(captureQueryBuildError(() => FamilyExpressionFactory.requireUnencrypted("verb()", [users.journal, users.email])).message)
                .toContain("verb() cannot take the encrypted column 'journal' of 'users'");
        });

        test("an empty candidate list passes — there is nothing to refuse", () => {
            expect(() => FamilyExpressionFactory.requireUnencrypted("verb()", [])).not.toThrow();
        });
    });
});
