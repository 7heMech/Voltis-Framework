import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TsVectorExpression } from "@voltis/modules/Database/Query/Expressions/TsVectorExpression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { TextOperators } from "@voltis/modules/Database/Query/Expressions/Types/TextOperators";

/**
 * The text family. Patterns always bind — `startsWith` / `endsWith` /
 * `contains` escape the LIKE metacharacters of the fragment they wrap,
 * so a literal `%` in a prefix stays literal. A uuid column is text
 * whose pattern operators the lens hides; the runtime refuses them too.
 */
export class TextExpression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    extends Expression<Type, Refs, NeverNull, Key>
    implements TextOperators<Refs>
{
    public declare readonly $family: "text";

    /** `false` for a uuid column — text whose pattern operators the lens hides and the runtime refuses. */
    public readonly supportsPatternOperators: boolean;

    public constructor(parts: ExpressionParts<Key>, options: { readonly supportsPatternOperators?: boolean } = {})
    {
        super(parts);
        this.supportsPatternOperators = options.supportsPatternOperators ?? true;
    }

    public like<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.Like, pattern);
    }

    public notLike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.NotLike, pattern);
    }

    public ilike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.ILike, pattern);
    }

    public notIlike<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.NotILike, pattern);
    }

    public startsWith(prefix: string): BooleanExpression<Refs>
    {
        return this.like(`${TextExpression.escapeLikeFragment(prefix)}%`);
    }

    public endsWith(suffix: string): BooleanExpression<Refs>
    {
        return this.like(`%${TextExpression.escapeLikeFragment(suffix)}`);
    }

    public contains(fragment: string): BooleanExpression<Refs>
    {
        return this.like(`%${TextExpression.escapeLikeFragment(fragment)}%`);
    }

    public regex<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.Regex, pattern);
    }

    public iregex<OtherRefs extends string = never>(pattern: Comparand<string, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.pattern(BinaryOperator.IRegex, pattern);
    }

    public lower(): TextExpression<string, Refs>
    {
        return this.transform(SqlFunctionName.Lower);
    }

    public upper(): TextExpression<string, Refs>
    {
        return this.transform(SqlFunctionName.Upper);
    }

    public trim(): TextExpression<string, Refs>
    {
        return this.transform(SqlFunctionName.Trim);
    }

    public length(): NumericExpression<number, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "function", name: SqlFunctionName.Length, arguments: [this.node] },
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    public concat<OtherRefs extends string = never>(other: Comparand<string, OtherRefs>): TextExpression<string, Refs | OtherRefs>
    {
        return new TextExpression(this.partsWith({
            node: { kind: "binary", operator: BinaryOperator.Concat, left: this.node, right: this.comparandNode(other) },
            referencedAliases: this.referencesWith(other),
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    /** `to_tsvector($config::regconfig, text)`; an unknown configuration fails loud at the server. */
    public toTsVector(configuration: string): TsVectorExpression<string, Refs>
    {
        if (configuration.length === 0 || configuration.includes("\0"))
        {
            throw new QueryBuildError("toTsVector() needs a non-empty text search configuration name");
        }

        return new TsVectorExpression(
            this.partsWith({
                node: {
                    kind: "function",
                    name: SqlFunctionName.ToTsVector,
                    arguments: [
                        {
                            kind: "bind",
                            value: configuration,
                            castTo: { kind: "sql_type", typeName: "regconfig", schemaName: null, isUserDefined: false, isArray: false },
                        },
                        this.node,
                    ],
                },
                family: ColumnFamily.Fulltext,
                decode: DeclaredDecode.None,
                isNeverNull: false,
                defaultKey: null,
            }),
            configuration
        );
    }

    /** Escapes `%`, `_` and the escape character itself so a wrapped fragment matches literally under LIKE. */
    private static escapeLikeFragment(fragment: string): string
    {
        return fragment.replace(/[\\%_]/g, (character) => `\\${character}`);
    }

    private pattern<OtherRefs extends string>(
        operator: BinaryOperator,
        pattern: Comparand<string, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        if (this.supportsPatternOperators === false)
        {
            throw new QueryBuildError(
                "pattern operators are not available on a uuid column — a uuid is not text; compare it with eq() or in()"
            );
        }

        return new BooleanExpression(
            { kind: "binary", operator, left: this.node, right: this.comparandNode(pattern) },
            this.referencesWith(pattern)
        );
    }

    private transform(name: SqlFunctionName): TextExpression<string, Refs>
    {
        return new TextExpression(this.partsWith({
            node: { kind: "function", name, arguments: [this.node] },
            isNeverNull: false,
            defaultKey: null,
        }));
    }
}
