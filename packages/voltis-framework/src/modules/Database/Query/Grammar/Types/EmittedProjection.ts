import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ProjectionShape } from "@voltis/modules/Database/Query/Execution/Types/ProjectionShape";
import type { ProjectionSource } from "@voltis/modules/Database/Query/Execution/Types/ProjectionSource";

/**
 * One emitted select-list item: the node it was emitted from (a set
 * operation's `order by` matches against it — `null` for the one cell
 * the grammar does not emit from an expression, an explain's plan
 * column), its alias and its output path.
 */
export type EmittedItem = {
    readonly node: ExpressionNode | null;
    readonly alias: string;
    readonly path: readonly string[];
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;
    readonly hidden: boolean;

    /** Set for an encrypted column's cell: what it decrypts under after assembly. */
    readonly encryption?: ColumnEncryption;

    /** Set for a vector column: the declared component count its projected cells are checked against on read. */
    readonly dimensions?: number;
};

/** What emitting a statement yields beside its text: the items of its select list (or returning clause) and, for a nested shape, its sources. */
export type EmittedProjection = {
    readonly shape: ProjectionShape;
    readonly items: readonly EmittedItem[];
    readonly sources: readonly ProjectionSource[];
};
