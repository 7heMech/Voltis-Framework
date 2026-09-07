/**
 * One node of a parsed `EXPLAIN (FORMAT JSON)` plan: the documented
 * Postgres keys camel-cased once (`Node Type` → `nodeType`, `Actual
 * Rows` → `actualRows`), absent ones `null`, child plans recursed
 * under `plans`, and every other key the server emitted preserved
 * under `extra` with the same camel-casing.
 */
export type PlanNode = {
    readonly nodeType: string;
    readonly relationName: string | null;
    readonly alias: string | null;
    readonly startupCost: number | null;
    readonly totalCost: number | null;
    readonly planRows: number | null;
    readonly planWidth: number | null;
    readonly actualStartupTime: number | null;
    readonly actualTotalTime: number | null;
    readonly actualRows: number | null;
    readonly actualLoops: number | null;
    readonly filter: string | null;
    readonly indexName: string | null;
    readonly indexCond: string | null;
    readonly joinType: string | null;
    readonly hashCond: string | null;
    readonly sortKey: readonly string[] | null;
    readonly plans: readonly PlanNode[];
    readonly extra: Readonly<Record<string, unknown>>;
};

/** What `explain()` returns: the root plan node, the timings `analyze` adds (`null` without it), triggers when reported, and the remaining top-level keys under `extra`. */
export type ExplainPlan = {
    readonly plan: PlanNode;
    readonly planningTimeMs: number | null;
    readonly executionTimeMs: number | null;
    readonly triggers: readonly unknown[] | null;
    readonly extra: Readonly<Record<string, unknown>>;
};
