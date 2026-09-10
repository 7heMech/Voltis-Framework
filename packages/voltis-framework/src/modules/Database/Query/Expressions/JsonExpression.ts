import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { BindNodes } from "@voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { JsonLeafExpression } from "@voltis/modules/Database/Query/Expressions/JsonLeafExpression";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { SqlTypeNodeFactory } from "@voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import type { BindNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { JsonbOperators } from "@voltis/modules/Database/Query/Expressions/Types/JsonbOperators";
import type { OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";

/** What distinguishes a `json` value from a `jsonb` one at runtime. */
export type JsonExpressionOptions = {
    /** `false` for a `json` column: the type has no equality, ordering, containment, key or update operators — a path reads it as jsonb. */
    readonly supportsJsonbOperators?: boolean;
};

/**
 * The jsonb family over a declared shape. Paths descend with `->` /
 * `#>` (keys bound, never spliced) into leaves that compare by their
 * own type; containment and key tests bind whole documents cast
 * `::jsonb`; the update expressions produce the new document for
 * `update().set(...)`.
 *
 * A `json` column rides the same class with `supportsJsonbOperators`
 * off — the uuid rule of the text family, doubled: the lens types the
 * members json lacks `never` (`JsonRefusedMembers`), and the runtime
 * refuses the same by name. `json` has no `=`, no btree operators and
 * none of the jsonb operators, so equality, ordering and the
 * jsonb-only members are refused; a path descends over `doc::jsonb`
 * so the leaf keeps its full typed comparison; `toJsonb()` is the
 * visible cast to everything else.
 */
export class JsonExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
    implements JsonbOperators<Refs, NonNullable<Type>>
{
    public declare readonly $family: "jsonb";

    public readonly supportsJsonbOperators: boolean;

    public constructor(parts: ExpressionParts, options: JsonExpressionOptions = {})
    {
        super(parts);
        this.supportsJsonbOperators = options.supportsJsonbOperators ?? true;
    }

    public override eq<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("eq()");

        return super.eq(value);
    }

    public override ne<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("ne()");

        return super.ne(value);
    }

    public override in<OtherRefs extends string = never>(
        values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("in()");

        return super.in(values);
    }

    public override notIn<OtherRefs extends string = never>(
        values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("notIn()");

        return super.notIn(values);
    }

    public override isDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("isDistinctFrom()");

        return super.isDistinctFrom(value);
    }

    public override isNotDistinctFrom<OtherRefs extends string = never>(value: Comparand<Type, OtherRefs> | null): BooleanExpression<Refs | OtherRefs>
    {
        this.requireJsonb("isNotDistinctFrom()");

        return super.isNotDistinctFrom(value);
    }

    public override asc(): OrderExpression<Refs>
    {
        this.requireJsonb("asc()");

        return super.asc();
    }

    public override desc(): OrderExpression<Refs>
    {
        this.requireJsonb("desc()");

        return super.desc();
    }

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
        this.requireJsonb("contains()");

        return this.test(BinaryOperator.Contains, this.documentBind(partial, "the document given to contains()"));
    }

    public containedBy(whole: Partial<NonNullable<Type>> & DatabaseValue): BooleanExpression<Refs>
    {
        this.requireJsonb("containedBy()");

        return this.test(BinaryOperator.ContainedBy, this.documentBind(whole, "the document given to containedBy()"));
    }

    public hasKey(key: string): BooleanExpression<Refs>
    {
        this.requireJsonb("hasKey()");

        return this.test(BinaryOperator.JsonHasKey, { kind: "bind", value: key, castTo: null });
    }

    public hasAnyKey(keys: readonly string[]): BooleanExpression<Refs>
    {
        this.requireJsonb("hasAnyKey()");

        return this.test(BinaryOperator.JsonHasAnyKey, JsonExpression.textArrayBind(keys));
    }

    public hasAllKeys(keys: readonly string[]): BooleanExpression<Refs>
    {
        this.requireJsonb("hasAllKeys()");

        return this.test(BinaryOperator.JsonHasAllKeys, JsonExpression.textArrayBind(keys));
    }

    public pathExists(jsonPath: string): BooleanExpression<Refs>
    {
        this.requireJsonb("pathExists()");

        return this.test(BinaryOperator.JsonPathExists, {
            kind: "bind",
            value: jsonPath,
            castTo: { kind: "sql_type", typeName: "jsonpath", schemaName: null, isUserDefined: false, isArray: false },
        });
    }

    /** `jsonb_array_length` — or `json_array_length`, the one operator the `json` type does have. */
    public arrayLength(): NumericExpression<number | null, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: {
                kind: "function",
                name: this.supportsJsonbOperators ? SqlFunctionName.JsonbArrayLength : SqlFunctionName.JsonArrayLength,
                arguments: [this.node],
            },
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    /** The document read as jsonb — `doc::jsonb` — with the whole jsonb surface; the visible cast out of `json`. */
    public toJsonb(): JsonExpression<NonNullable<Type>, Refs>
    {
        return new JsonExpression(
            this.partsWith({ node: JsonExpression.readAsJsonb(this.node), isNeverNull: false, defaultKey: null }),
            { supportsJsonbOperators: true }
        );
    }

    public setField<Key extends keyof NonNullable<Type> & string>(key: Key, value: NonNullable<Type>[Key] & DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        return this.setPath([key], value);
    }

    public setPath(keys: readonly string[], value: DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        this.requireJsonb("setPath()");

        if (keys.length === 0)
        {
            throw new QueryBuildError("setPath() needs at least one key");
        }

        return this.rewrite({
            kind: "function",
            name: SqlFunctionName.JsonbSet,
            arguments: [this.node, JsonExpression.textArrayBind(keys), this.documentBind(value, "the value given to setPath()")],
        });
    }

    public merge(partial: Partial<NonNullable<Type>> & DatabaseValue): JsonExpression<NonNullable<Type>, Refs>
    {
        this.requireJsonb("merge()");

        return this.rewrite({ kind: "binary", operator: BinaryOperator.Concat, left: this.node, right: this.documentBind(partial, "the document given to merge()") });
    }

    public removeKey(key: string): JsonExpression<NonNullable<Type>, Refs>
    {
        this.requireJsonb("removeKey()");

        return this.rewrite({ kind: "binary", operator: BinaryOperator.Minus, left: this.node, right: { kind: "bind", value: key, castTo: null } });
    }

    public removePath(keys: readonly string[]): JsonExpression<NonNullable<Type>, Refs>
    {
        this.requireJsonb("removePath()");

        if (keys.length === 0)
        {
            throw new QueryBuildError("removePath() needs at least one key");
        }

        return this.rewrite({ kind: "binary", operator: BinaryOperator.JsonDeletePath, left: this.node, right: JsonExpression.textArrayBind(keys) });
    }

    /**
     * A whole document compares — and assigns — as JSON: encoded and
     * cast to the document's own type, never handed to the driver
     * raw, which would send an array as a Postgres array literal and
     * so ask for the empty OBJECT where `eq([])` asked for the empty
     * array. A null comparand stays SQL NULL: only the null-safe pair
     * reaches here with one, and it means the absent value rather
     * than the JSON document `null`.
     */
    protected override bindComparand(value: DatabaseValue): ExpressionNode
    {
        if (value === null)
        {
            return { kind: "bind", value: null, castTo: null };
        }

        return this.documentBind(value, "a json document comparand");
    }

    /** An `in` list of whole documents — one `jsonb[]` bind, exactly as a leaf's list binds. */
    protected override bindComparandList(values: readonly DatabaseValue[]): BindNode
    {
        return BindNodes.jsonDocumentList(values);
    }

    /** One document bound under the type this expression IS — `json` never carries a jsonb cast it cannot honour. */
    private documentBind(value: DatabaseValue, subject: string): BindNode
    {
        return BindNodes.jsonDocument(value, this.supportsJsonbOperators ? "jsonb" : "json", subject);
    }

    private static textArrayBind(keys: readonly string[]): BindNode
    {
        return {
            kind: "bind",
            value: keys,
            castTo: { kind: "sql_type", typeName: "text", schemaName: null, isUserDefined: false, isArray: true },
        };
    }

    /** `expression::jsonb` — how a `json` document is read wherever a jsonb operator is applied to it. */
    private static readAsJsonb(node: ExpressionNode): ExpressionNode
    {
        return { kind: "cast", expression: node, targetType: SqlTypeNodeFactory.builtIn("jsonb") };
    }

    /** A path descends over the document as jsonb — a `json` column's is cast first — so the leaf compares by its own type either way. */
    private descend<Leaf>(keys: readonly string[]): JsonLeafExpression<Leaf, Refs>
    {
        const document = this.supportsJsonbOperators ? this.node : JsonExpression.readAsJsonb(this.node);

        return new JsonLeafExpression(this.partsWith({
            node: { kind: "json_path", expression: document, path: keys, asText: false },
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    private test(operator: BinaryOperator, right: ExpressionNode): BooleanExpression<Refs>
    {
        return new BooleanExpression({ kind: "binary", operator, left: this.node, right }, this.referencedAliases);
    }

    /** Every rewrite is a jsonb operator's result, so the new document carries the whole surface. */
    private rewrite(node: ExpressionNode): JsonExpression<NonNullable<Type>, Refs>
    {
        return new JsonExpression(this.partsWith({ node, isNeverNull: false, defaultKey: null }), { supportsJsonbOperators: true });
    }

    private requireJsonb(verb: string): void
    {
        if (this.supportsJsonbOperators)
        {
            return;
        }

        throw new QueryBuildError(
            `${verb} is not available on a json column — the json type has no equality, ordering, containment, key or update ` +
            "operators; declare the column jsonb(), or read it as jsonb with toJsonb()"
        );
    }
}
