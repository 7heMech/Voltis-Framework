import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { FrameBoundNode, FrameNode, WindowFunctionNode, WindowNameNode, WindowSpecNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { FrameBoundSpec, FrameSpec } from "@voltis/modules/Database/Query/Expressions/Types/FrameSpec";
import type { WindowSpec } from "@voltis/modules/Database/Query/Expressions/Types/WindowSpec";

/**
 * A window call — `rowNumber()`, `lag(...)`, or an aggregate `.over(...)`.
 * Extends the numeric family at runtime for the same reason the
 * aggregates do; the `WindowOf` lens hides what does not apply. A
 * window without `.over(...)` is refused by the grammar, never
 * emitted.
 */
export class WindowExpression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    extends NumericExpression<Type, Refs, NeverNull, Key>
{
    public readonly windowNode: WindowFunctionNode;

    public constructor(parts: ExpressionParts<Key> & { readonly node: WindowFunctionNode })
    {
        super(parts);
        this.windowNode = parts.node;
    }

    public over<OtherRefs extends string = never>(
        window: WindowSpec<OtherRefs> | string
    ): WindowExpression<Type, Refs | OtherRefs, NeverNull, Key>
    {
        const resolved = WindowExpression.resolveWindow(window);

        return new WindowExpression({
            ...this.partsWith({ referencedAliases: Expression.mergeAliases(this.referencedAliases, resolved.referencedAliases) }),
            node: { ...this.windowNode, over: resolved.over },
        });
    }

    /** A window spec or a declared window name as the `over` node, with the aliases the spec references. */
    public static resolveWindow<Refs extends string>(
        window: WindowSpec<Refs> | string
    ): { readonly over: WindowSpecNode | WindowNameNode; readonly referencedAliases: readonly string[] }
    {
        if (typeof window === "string")
        {
            if (window.length === 0 || window.includes("\0"))
            {
                throw new QueryBuildError("a window name must be a non-empty name without NUL characters");
            }

            return { over: { kind: "window_name", name: window }, referencedAliases: [] };
        }

        const partitionBy = window.partitionBy ?? [];
        const orderBy = window.orderBy ?? [];
        const encryptedPartition = partitionBy.find((expression) => expression.family === ColumnFamily.Encrypted);

        // Ciphertext is randomised per encryption: partitioned by it,
        // every row forms its own partition — valid SQL, wrong answer.
        if (encryptedPartition !== undefined)
        {
            throw new QueryBuildError(
                `a window cannot partition by ${Expression.describeEncrypted(encryptedPartition)} — ciphertext is randomised per ` +
                "encryption, so every row would form its own partition; partition by another column"
            );
        }

        return {
            over: {
                kind: "window_spec",
                partitionBy: partitionBy.map((expression) => expression.node),
                orderBy: orderBy.map((order) => order.node),
                frame: window.frame === undefined ? null : WindowExpression.frameNode(window.frame),
            },
            referencedAliases: Expression.mergeAliases(
                ...partitionBy.map((expression) => expression.referencedAliases),
                ...orderBy.map((order) => order.referencedAliases)
            ),
        };
    }

    private static frameNode(frame: FrameSpec): FrameNode
    {
        return {
            kind: "frame",
            mode: frame.mode,
            start: WindowExpression.frameBoundNode(frame.start),
            end: frame.end === undefined ? null : WindowExpression.frameBoundNode(frame.end),
        };
    }

    private static frameBoundNode(bound: FrameBoundSpec): FrameBoundNode
    {
        const takesOffset = bound.bound === FrameBoundKind.Preceding || bound.bound === FrameBoundKind.Following;

        if (takesOffset)
        {
            if (bound.offset === undefined || Number.isSafeInteger(bound.offset) === false || bound.offset < 0)
            {
                throw new QueryBuildError(`a '${bound.bound}' frame bound needs a non-negative integer offset`);
            }

            return { kind: "frame_bound", bound: bound.bound, offset: bound.offset };
        }

        if (bound.offset !== undefined)
        {
            throw new QueryBuildError(`a '${bound.bound}' frame bound takes no offset`);
        }

        return { kind: "frame_bound", bound: bound.bound, offset: null };
    }
}
