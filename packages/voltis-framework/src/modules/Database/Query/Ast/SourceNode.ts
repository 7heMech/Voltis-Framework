import type { ExpressionNode, SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { JoinKind } from "@voltis/modules/Database/Query/Ast/JoinKind";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** A declared table under an alias; `schema` qualifies when set. */
export type TableSourceNode = {
    readonly kind: "table";
    readonly name: string;
    readonly schema: string | null;
    readonly alias: string;
};

/** A named query (`.as(name)`) standing in `from` / a join / `using`; as a CTE member the name alone is emitted. */
export type SubquerySourceNode = {
    readonly kind: "subquery_source";
    readonly statement: SelectStatementNode | SetOperationNode;
    readonly alias: string;
};

/** A typed `VALUES` list — every cell cast so the server can type it under binds. */
export type ValuesSourceNode = {
    readonly kind: "values";
    readonly alias: string;
    readonly columns: readonly { readonly name: string; readonly type: SqlTypeNode }[];
    readonly rows: readonly (readonly ExpressionNode[])[];
};

export type SourceNode =
    | TableSourceNode
    | SubquerySourceNode
    | ValuesSourceNode;

/** A join attached to a select; `on` is `null` for a cross join. */
export type JoinNode = {
    readonly kind: "join";
    readonly joinKind: JoinKind;
    readonly lateral: boolean;
    readonly source: SourceNode;
    readonly on: ExpressionNode | null;
};

export type CteNode = {
    readonly kind: "cte";
    readonly name: string;
    readonly statement: SelectStatementNode | SetOperationNode;
    readonly recursive: boolean;
    readonly columnNames: readonly string[] | null;
};

/** The `with` clause; `recursive` when any member is. */
export type WithNode = {
    readonly kind: "with";
    readonly recursive: boolean;
    readonly ctes: readonly CteNode[];
};
