import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { AssignmentNode, MergeArmNode, OnConflictNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { DistinctNode, LockNode, NamedWindowNode, OrderItemNode, ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { JoinNode, SourceNode, TableSourceNode, WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";
import type { SetOperator } from "@voltis/modules/Database/Query/Ast/SetOperator";

/**
 * The statement nodes — plain data the grammar compiles to a
 * `CompiledStatement`. A `null` projection on a select means "every
 * declared column of every source", expanded by the grammar from the
 * declarations; the builder never emits `select *`.
 */
export type SelectStatementNode = {
    readonly kind: "select";
    readonly with: WithNode | null;
    readonly distinct: DistinctNode | null;
    readonly projection: readonly ProjectionItemNode[] | null;
    readonly from: SourceNode | null;
    readonly joins: readonly JoinNode[];
    readonly where: ExpressionNode | null;
    readonly groupBy: readonly ExpressionNode[];
    readonly having: ExpressionNode | null;
    readonly windows: readonly NamedWindowNode[];
    readonly orderBy: readonly OrderItemNode[];
    readonly limit: number | null;
    readonly offset: number | null;
    readonly lock: LockNode | null;
};

/** Two select statements under a set operator; ordering and limits apply to the compound. */
export type SetOperationNode = {
    readonly kind: "set_operation";
    readonly with: WithNode | null;
    readonly operator: SetOperator;
    readonly left: SelectStatementNode | SetOperationNode;
    readonly right: SelectStatementNode | SetOperationNode;
    readonly orderBy: readonly OrderItemNode[];
    readonly limit: number | null;
    readonly offset: number | null;
};

/** `rows` for a value list, `select` for `insert … select`; exactly one is set. */
export type InsertStatementNode = {
    readonly kind: "insert";
    readonly with: WithNode | null;
    readonly target: TableSourceNode;
    readonly columns: readonly string[];
    readonly rows: readonly (readonly ExpressionNode[])[] | null;
    readonly select: SelectStatementNode | SetOperationNode | null;
    readonly onConflict: OnConflictNode | null;
    readonly returning: readonly ProjectionItemNode[] | null;
};

export type UpdateStatementNode = {
    readonly kind: "update";
    readonly with: WithNode | null;
    readonly target: TableSourceNode;
    readonly assignments: readonly AssignmentNode[];
    readonly from: readonly SourceNode[];
    readonly where: ExpressionNode | null;
    readonly returning: readonly ProjectionItemNode[] | null;
};

export type DeleteStatementNode = {
    readonly kind: "delete";
    readonly with: WithNode | null;
    readonly target: TableSourceNode;
    readonly using: readonly SourceNode[];
    readonly where: ExpressionNode | null;
    readonly returning: readonly ProjectionItemNode[] | null;
};

export type MergeStatementNode = {
    readonly kind: "merge";
    readonly with: WithNode | null;
    readonly target: TableSourceNode;
    readonly source: SourceNode;
    readonly on: ExpressionNode;
    readonly arms: readonly MergeArmNode[];
    readonly returning: readonly ProjectionItemNode[] | null;
};

export type TruncateStatementNode = {
    readonly kind: "truncate";
    readonly tables: readonly TableSourceNode[];
    readonly restartIdentity: boolean;
    readonly cascade: boolean;
};

/** The statements a `returning` clause can hang on. */
export type WriteStatementNode =
    | InsertStatementNode
    | UpdateStatementNode
    | DeleteStatementNode
    | MergeStatementNode;

export type ExplainStatementNode = {
    readonly kind: "explain";
    readonly statement: Exclude<StatementNode, ExplainStatementNode>;
    readonly analyze: boolean;
    readonly buffers: boolean;
    readonly verbose: boolean;
};

export type StatementNode =
    | SelectStatementNode
    | SetOperationNode
    | InsertStatementNode
    | UpdateStatementNode
    | DeleteStatementNode
    | MergeStatementNode
    | TruncateStatementNode
    | ExplainStatementNode;
