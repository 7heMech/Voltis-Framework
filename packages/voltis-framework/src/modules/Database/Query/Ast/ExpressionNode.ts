import type { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import type { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DatePartField } from "@voltis/modules/Database/Query/Ast/DatePartField";
import type { FragmentInterpolation } from "@voltis/modules/Database/Query/Expressions/Types/FragmentInterpolation";
import type { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import type { FrameMode } from "@voltis/modules/Database/Query/Ast/FrameMode";
import type { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import type { OrderItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import type { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";
import type { UnaryOperator } from "@voltis/modules/Database/Query/Ast/UnaryOperator";
import type { VectorDistanceOperator } from "@voltis/modules/Database/Query/Ast/VectorDistanceOperator";
import type { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";

/**
 * The expression nodes — plain data with an as-const `kind`, no logic.
 * An expression does one of three things when compiled: references an
 * identifier (escaped through the dialect), binds a value (always a
 * parameter), or composes other nodes with a closed vocabulary of
 * operators and function names. Every vocabulary here is that closed
 * set; a value outside it fails inside the grammar.
 */

/** A column reference: the table ALIAS, the SQL column name, and the property the row is keyed by. */
export type ColumnNode = {
    readonly kind: "column";
    readonly table: string;
    readonly column: string;
    readonly property: string;
};

/**
 * A SQL type for a cast (`$n::type`, `$n::"schema"."type"[]`). A
 * user-defined type (an enum) is escaped as an identifier by the
 * grammar; a built-in name (`numeric`, `vector`, `interval`) is
 * emitted bare.
 */
export type SqlTypeNode = {
    readonly kind: "sql_type";
    readonly typeName: string;
    readonly schemaName: string | null;
    readonly isUserDefined: boolean;
    readonly isArray: boolean;
};

/** A bound parameter — the ONLY route a value takes to the server — with an optional cast. */
export type BindNode = {
    readonly kind: "bind";
    readonly value: DatabaseValue;
    readonly castTo: SqlTypeNode | null;

    /** Set when the value is an encrypted column's PLAINTEXT: the execution boundary encrypts it before any driver sees it. */
    readonly encryption?: ColumnEncryption;
};

/** The `DEFAULT` keyword in an insert's value list. */
export type DefaultNode = {
    readonly kind: "default";
};

/**
 * The time a write stamps its table's timestamps with: one bound value,
 * the framework clock read once when the statement compiles, so a
 * builder that runs twice stamps two times, and every stamp in one
 * statement holds the same one.
 */
export type StatementTimeNode = {
    readonly kind: "statement_time";
};

export type BinaryNode = {
    readonly kind: "binary";
    readonly operator: BinaryOperator;
    readonly left: ExpressionNode;
    readonly right: ExpressionNode;
};

export type UnaryNode = {
    readonly kind: "unary";
    readonly operator: UnaryOperator;
    readonly operand: ExpressionNode;
};

/** An n-ary `and` / `or`; same-operator nesting is flattened at construction. */
export type LogicalNode = {
    readonly kind: "logical";
    readonly operator: LogicalOperator;
    readonly operands: readonly ExpressionNode[];
};

export type FunctionNode = {
    readonly kind: "function";
    readonly name: SqlFunctionName;
    readonly arguments: readonly ExpressionNode[];
};

/** An aggregate call; empty `arguments` on `count` is `count(*)`. */
export type AggregateNode = {
    readonly kind: "aggregate";
    readonly name: AggregateName;
    readonly arguments: readonly ExpressionNode[];
    readonly distinct: boolean;
    readonly filter: ExpressionNode | null;
};

/** A window call — a window function or an aggregate over a window; `over: null` is refused by the grammar. */
export type WindowFunctionNode = {
    readonly kind: "window_function";
    readonly name: WindowFunctionName | AggregateName;
    readonly arguments: readonly ExpressionNode[];
    readonly filter: ExpressionNode | null;
    readonly over: WindowSpecNode | WindowNameNode | null;
};

export type WindowSpecNode = {
    readonly kind: "window_spec";
    readonly partitionBy: readonly ExpressionNode[];
    readonly orderBy: readonly OrderItemNode[];
    readonly frame: FrameNode | null;
};

/** A reference to a window declared with `.window(name, spec)` on the query. */
export type WindowNameNode = {
    readonly kind: "window_name";
    readonly name: string;
};

export type FrameNode = {
    readonly kind: "frame";
    readonly mode: FrameMode;
    readonly start: FrameBoundNode;
    readonly end: FrameBoundNode | null;
};

export type FrameBoundNode = {
    readonly kind: "frame_bound";
    readonly bound: FrameBoundKind;
    readonly offset: number | null;
};

export type CaseNode = {
    readonly kind: "case";
    readonly branches: readonly { readonly condition: ExpressionNode; readonly result: ExpressionNode }[];
    readonly otherwise: ExpressionNode | null;
};

export type CastNode = {
    readonly kind: "cast";
    readonly expression: ExpressionNode;
    readonly targetType: SqlTypeNode;
};

/** A scalar / single-column subquery in expression position. */
export type SubqueryNode = {
    readonly kind: "subquery";
    readonly statement: SelectStatementNode | SetOperationNode;
};

export type ExistsNode = {
    readonly kind: "exists";
    readonly statement: SelectStatementNode | SetOperationNode;
    readonly negated: boolean;
};

/** `x = any($n)` / `x <> all($n)` — the whole list is ONE array bind. */
export type InListNode = {
    readonly kind: "in_list";
    readonly expression: ExpressionNode;
    readonly list: BindNode;
    readonly negated: boolean;
};

export type InSubqueryNode = {
    readonly kind: "in_subquery";
    readonly expression: ExpressionNode;
    readonly statement: SelectStatementNode | SetOperationNode;
    readonly negated: boolean;
};

export type BetweenNode = {
    readonly kind: "between";
    readonly expression: ExpressionNode;
    readonly low: ExpressionNode;
    readonly high: ExpressionNode;
    readonly negated: boolean;
};

/** A row constructor — keyset comparisons and `distinct on` tuples. */
export type RowNode = {
    readonly kind: "row";
    readonly items: readonly ExpressionNode[];
};

/**
 * A JSON path into a document: one key emits `->`, several emit `#>`;
 * `asText` selects the `->>` / `#>>` text forms. Keys are bound, never
 * spliced.
 */
export type JsonPathNode = {
    readonly kind: "json_path";
    readonly expression: ExpressionNode;
    readonly path: readonly string[];
    readonly asText: boolean;
};

export type VectorDistanceNode = {
    readonly kind: "vector_distance";
    readonly operator: VectorDistanceOperator;
    readonly left: ExpressionNode;
    readonly right: ExpressionNode;
};

/** A parsed full-text query; a `null` configuration takes the server's default. */
export type TsQueryNode = {
    readonly kind: "tsquery";
    readonly parser: TsQueryParser;
    readonly configuration: string | null;
    readonly text: ExpressionNode;
};

/** `(expression at time zone $n)`; the zone binds as a parameter. */
export type AtTimeZoneNode = {
    readonly kind: "at_time_zone";
    readonly expression: ExpressionNode;
    readonly zone: string;
};

export type ExtractNode = {
    readonly kind: "extract";
    readonly field: DatePartField;
    readonly expression: ExpressionNode;
};

/** `excluded.column` inside an `on conflict … do update` arm. */
export type ExcludedNode = {
    readonly kind: "excluded";
    readonly column: string;
};

export type MergeActionNode = {
    readonly kind: "merge_action";
};

/** A typed `sql` fragment — the one escape hatch; every interpolation binds or splices by the tagged-template rules. */
export type SqlFragmentNode = {
    readonly kind: "sql_fragment";
    readonly fragment: SqlFragment<FragmentInterpolation>;
};

export type ExpressionNode =
    | ColumnNode
    | SqlTypeNode
    | BindNode
    | DefaultNode
    | StatementTimeNode
    | BinaryNode
    | UnaryNode
    | LogicalNode
    | FunctionNode
    | AggregateNode
    | WindowFunctionNode
    | WindowSpecNode
    | WindowNameNode
    | FrameNode
    | FrameBoundNode
    | CaseNode
    | CastNode
    | SubqueryNode
    | ExistsNode
    | InListNode
    | InSubqueryNode
    | BetweenNode
    | RowNode
    | JsonPathNode
    | VectorDistanceNode
    | TsQueryNode
    | AtTimeZoneNode
    | ExtractNode
    | ExcludedNode
    | MergeActionNode
    | SqlFragmentNode;
