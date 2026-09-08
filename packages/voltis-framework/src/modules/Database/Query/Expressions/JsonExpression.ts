import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { JsonLeafExpression } from "@voltis/modules/Database/Query/Expressions/JsonLeafExpression";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { BindNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { JsonbOperators } from "@voltis/modules/Database/Query/Expressions/Types/JsonbOperators";

/**
 * The jsonb family over a declared shape. Paths descend with `->` /
 * `#>` (keys bound, never spliced) into leaves that compare by their
 * own type; containment and key tests bind whole documents cast
 * `::jsonb`; the update expressions produce the new document for
 * `update().set(...)`.
 */
export class JsonExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
    implements JsonbOperators<Refs, NonNullable<Type>>
{
    public declare readonly $family: "jsonb";

    public field<Key extends keyof NonNullable<Type> & string>(key: Key): JsonLeafExpression<NonNullable<Type>[Key] | null, Refs>
    {
        return this.descend([key]);
    }

    public path(...keys: readonly string[]): JsonLeafExpression<unknown, Refs>
    {
        if (keys.length === 0)
        {
            throw new QueryBuildError("path() needs at least one key");
        }

        return this.descend(keys);
    }

    public contains(partial: Partial<NonNullable<Type>> & DatabaseValue): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.Contains, JsonExpression.jsonBind(partial));
    }

    public containedBy(whole: Partial<NonNullable<Type>> & DatabaseValue): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.ContainedBy, JsonExpression.jsonBind(whole));
    }

    public hasKey(key: string): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.JsonHasKey, { kind: "bind", value: key, castTo: null });
    }

    public hasAnyKey(keys: readonly string[]): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.JsonHasAnyKey, JsonExpression.textArrayBind(keys));
    }

    public hasAllKeys(keys: readonly string[]): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.JsonHasAllKeys, JsonExpression.textArrayBind(keys));
    }

    public pathExists(jsonPath: string): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.JsonPathExists, {
            kind: "bind",
            value: jsonPath,
            castTo: { kind: "sql_type", typeName: "jsonpath", schemaName: null, isUserDefined: false, isArray: false },
        });
    }

    public arrayLength(): NumericExpression<number | null, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "function", name: SqlFunctionName.JsonbArrayLength, arguments: [this.node] },
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    public setField<Key extends keyof NonNullable<Type> & string>(key: Key, value: NonNullable<Type>[Key] & DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        return this.setPath([key], value);
    }

    public setPath(keys: readonly string[], value: DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        if (keys.length === 0)
        {
            throw new QueryBuildError("setPath() needs at least one key");
        }

        return this.rewrite({
            kind: "function",
            name: SqlFunctionName.JsonbSet,
            arguments: [this.node, JsonExpression.textArrayBind(keys), JsonExpression.jsonBind(value)],
        });
    }

    public merge(partial: Partial<NonNullable<Type>> & DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        return this.rewrite({ kind: "binary", operator: BinaryOperator.Concat, left: this.node, right: JsonExpression.jsonBind(partial) });
    }

    public removeKey(key: string): JsonExpression<NonNullable<Type>, Refs>
    {
        return this.rewrite({ kind: "binary", operator: BinaryOperator.Minus, left: this.node, right: { kind: "bind", value: key, castTo: null } });
    }

    public removePath(keys: readonly string[]): JsonExpression<NonNullable<Type>, Refs>
    {
        if (keys.length === 0)
        {
            throw new QueryBuildError("removePath() needs at least one key");
        }

        return this.rewrite({ kind: "binary", operator: BinaryOperator.JsonDeletePath, left: this.node, right: JsonExpression.textArrayBind(keys) });
    }

    /**
     * A whole document or fragment, bound as JSON text and cast
     * `::jsonb`. Encoded here, once: the driver sends a string as it is
     * and a JavaScript array as a Postgres array literal, neither of
     * which is JSON — so a leaf value or a list would fail the cast at
     * the server unless every site encodes before binding.
     */
    public static jsonBind(value: DatabaseValue): BindNode
    {
        return {
            kind: "bind",
            value: JSON.stringify(value),
            castTo: { kind: "sql_type", typeName: "jsonb", schemaName: null, isUserDefined: false, isArray: false },
        };
    }

    private static textArrayBind(keys: readonly string[]): BindNode
    {
        return {
            kind: "bind",
            value: keys,
            castTo: { kind: "sql_type", typeName: "text", schemaName: null, isUserDefined: false, isArray: true },
        };
    }

    private descend<Leaf>(keys: readonly string[]): JsonLeafExpression<Leaf, Refs>
    {
        return new JsonLeafExpression(this.partsWith({
            node: { kind: "json_path", expression: this.node, path: keys, asText: false },
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    private test(operator: BinaryOperator, right: ExpressionNode): BooleanExpression<Refs>
    {
        return new BooleanExpression({ kind: "binary", operator, left: this.node, right }, this.referencedAliases);
    }

    private rewrite(node: ExpressionNode): JsonExpression<NonNullable<Type>, Refs>
    {
        return new JsonExpression(this.partsWith({ node, isNeverNull: false, defaultKey: null }));
    }
}
