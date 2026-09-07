import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ExpressionNode, WindowSpecNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import type { LockWait } from "@voltis/modules/Database/Query/Ast/LockWait";
import type { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import type { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";

/**
 * One projected item: the expression, the key the output row carries it
 * under, and what the decoder needs to read its cell. `hidden` items
 * ride the projection for keyset ordering and are stripped by the
 * assembler — never part of the returned row.
 */
export type ProjectionItemNode = {
    readonly kind: "projection_item";
    readonly expression: ExpressionNode;
    readonly outputKey: string;
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;
    readonly hidden: boolean;
};

export type OrderItemNode = {
    readonly kind: "order_item";
    readonly expression: ExpressionNode;
    readonly direction: SortDirection;
    readonly nulls: NullPlacement | null;
};

/** `distinct` when `on` is empty; `distinct on (…)` otherwise. */
export type DistinctNode = {
    readonly kind: "distinct";
    readonly on: readonly ExpressionNode[];
};

/** A locking clause; `of` names the aliases to lock when narrower than the whole statement. */
export type LockNode = {
    readonly kind: "lock";
    readonly strength: LockStrength;
    readonly wait: LockWait;
    readonly of: readonly string[];
};

export type NamedWindowNode = {
    readonly kind: "named_window";
    readonly name: string;
    readonly spec: WindowSpecNode;
};
