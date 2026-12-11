import { ArrayExpression } from "#voltis/modules/Database/Query/Expressions/ArrayExpression";
import { BinaryDataExpression } from "#voltis/modules/Database/Query/Expressions/BinaryDataExpression";
import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { EnumExpression } from "#voltis/modules/Database/Query/Expressions/EnumExpression";
import { JsonExpression } from "#voltis/modules/Database/Query/Expressions/JsonExpression";
import { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { TemporalExpression } from "#voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TextExpression } from "#voltis/modules/Database/Query/Expressions/TextExpression";
import { TsVectorExpression } from "#voltis/modules/Database/Query/Expressions/TsVectorExpression";
import { VectorExpression } from "#voltis/modules/Database/Query/Expressions/VectorExpression";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/** The widest expression type — what a family-agnostic constructor returns; the caller's lens narrows it. */
export type AnyExpression = Expression<unknown, string, boolean>;

/**
 * Builds the family class for a DERIVED value — `coalesce`, `nullif`,
 * `greatest`, `least`, `cast`, a `case` — keyed on the family literal
 * (never a class name) and fail-closed. `deriveFrom` carries the
 * facts a family needs beyond its literal (the enum type, the
 * temporal kind, the vector dimensions, the full-text configuration)
 * over from the source expression. `requireUnencrypted` is the
 * refusal every composition runs FIRST, over every argument — the
 * family source is one argument among them, never the only guard.
 */
export class FamilyExpressionFactory
{
    public static deriveFrom(source: AnyExpression, parts: ExpressionParts): AnyExpression
    {
        if (source instanceof EnumExpression)
        {
            return new EnumExpression(parts, source.enumType);
        }

        if (source instanceof TemporalExpression)
        {
            return new TemporalExpression(parts, source.temporalKind);
        }

        if (source instanceof VectorExpression)
        {
            return new VectorExpression(parts, source.declaredDimensions);
        }

        if (source instanceof TsVectorExpression)
        {
            return new TsVectorExpression(parts, source.configuration);
        }

        return FamilyExpressionFactory.create(parts.family, parts);
    }

    public static create(family: ColumnFamily, parts: ExpressionParts): AnyExpression
    {
        switch (family)
        {
            case ColumnFamily.Numeric:
                return new NumericExpression(parts);
            case ColumnFamily.Text:
                return new TextExpression(parts);
            case ColumnFamily.Boolean:
                return new BooleanExpression(parts.node, parts.referencedAliases, {
                    isNeverNull: parts.isNeverNull,
                    defaultKey: parts.defaultKey,
                });
            case ColumnFamily.Temporal:
                return new TemporalExpression(parts, null);
            case ColumnFamily.Jsonb:
                return new JsonExpression(parts);
            case ColumnFamily.Binary:
                return new BinaryDataExpression(parts);
            case ColumnFamily.Array:
                return new ArrayExpression(parts);
            case ColumnFamily.Vector:
                return new VectorExpression(parts, null);
            case ColumnFamily.Fulltext:
                return new TsVectorExpression(parts, null);
            case ColumnFamily.Opaque:
                return new Expression(parts);
            case ColumnFamily.Enum:
                throw new QueryBuildError(
                    "an enum-typed derived value needs its enum type — derive it from an enum column or cast to an enum declaration"
                );
            case ColumnFamily.Encrypted:
                throw FamilyExpressionFactory.encryptedRefusal("a derived expression");
            default:
                return FamilyExpressionFactory.unknownFamily(family);
        }
    }

    /**
     * The argument-position refusal every composition passes BEFORE it
     * picks a family source: an encrypted column in ANY argument — not
     * only the first — would compute over ciphertext on the read side,
     * and bind a plaintext beside the token in the clear on the write
     * side. Values pass; only an expression can carry the family.
     */
    public static requireUnencrypted(verb: string, candidates: readonly unknown[]): void
    {
        for (const candidate of candidates)
        {
            if (candidate instanceof Expression && candidate.family === ColumnFamily.Encrypted)
            {
                throw FamilyExpressionFactory.encryptedRefusal(verb, candidate);
            }
        }
    }

    private static encryptedRefusal(subject: string, candidate: AnyExpression | null = null): QueryBuildError
    {
        const described = candidate === null ? "an encrypted column's value" : Expression.describeEncrypted(candidate);

        return new QueryBuildError(
            `${subject} cannot take ${described} — the database holds only its ciphertext, ` +
            "so the expression would compute on the token, and a plaintext bound beside it would cross the wire in the clear; " +
            "read the rows and compute in the application"
        );
    }

    private static unknownFamily(family: never): never
    {
        throw new QueryBuildError(`unknown column family '${String(family)}'`);
    }
}
