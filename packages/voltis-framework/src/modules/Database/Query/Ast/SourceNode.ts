import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ExpressionNode, SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { JoinKind } from "@voltis/modules/Database/Query/Ast/JoinKind";
import type { SelectStatementNode, SetOperationNode, WriteStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** One declared column as a table source carries it: the property the row is keyed by, the SQL column, and what the decoder needs. */
export type TableSourceColumnNode = {
    readonly property: string;
    readonly column: string;
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;

    /** Set for an encrypted column: what its projected cells decrypt under. */
    readonly encryption?: ColumnEncryption;

    /** Set for a vector column: the declared component count its projected cells are checked against on read. */
    readonly dimensions?: number;
};

/**
 * A declared table under an alias; `schema` qualifies when set. The
 * declaration's columns ride along in declaration order — what a
 * `null` projection expands to — with the primary key's properties,
 * which decide the nested-null rule for a joined source.
 */
export type TableSourceNode = {
    readonly kind: "table";
    readonly name: string;
    readonly schema: string | null;
    readonly alias: string;
    readonly columns: readonly TableSourceColumnNode[];
    readonly primaryKey: readonly string[];

    /**
     * Set when the table declares the `softDeletes` option: the property
     * of the column whose non-null value marks a row retired, which the
     * builders' read filter tests.
     */
    readonly softDeleteColumn?: string;
};

/**
 * A named query (`.as(name)`) standing in `from` / a join / `using`; as
 * a CTE member the name alone is emitted. A write with a returning
 * clause is a data-modifying query: it stands only as a CTE member and
 * is refused wherever it would have to be inlined.
 */
export type SubquerySourceNode = {
    readonly kind: "subquery_source";
    readonly statement: SelectStatementNode | SetOperationNode | WriteStatementNode;
    readonly alias: string;
};

/** One column of a `VALUES` source: its name, the type every cell is cast to, and what the decoder needs when it is projected. */
export type ValuesSourceColumnNode = {
    readonly name: string;
    readonly type: SqlTypeNode;
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;

    /** Set for a vector column: the declared component count its projected cells are checked against on read. */
    readonly dimensions?: number;
};

/** A typed `VALUES` list — every cell cast so the server can type it under binds. */
export type ValuesSourceNode = {
    readonly kind: "values";
    readonly alias: string;
    readonly columns: readonly ValuesSourceColumnNode[];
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
    readonly statement: SelectStatementNode | SetOperationNode | WriteStatementNode;
    readonly recursive: boolean;
    readonly columnNames: readonly string[] | null;
};

/** The `with` clause; `recursive` when any member is. */
export type WithNode = {
    readonly kind: "with";
    readonly recursive: boolean;
    readonly ctes: readonly CteNode[];
};
