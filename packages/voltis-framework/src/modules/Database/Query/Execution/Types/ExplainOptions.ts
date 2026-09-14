/**
 * What `explain()` takes: the `EXPLAIN` options the parsed plan
 * supports. `analyze` executes the statement to report actual times
 * and row counts, and is a read's option only. `analyzeAndWrite` is
 * the write's: the write is PERFORMED, for real, behind the debugging
 * verb — an explicit opt-in, best paired with a transaction you roll
 * back when the plan is all you want. Neither is accepted on the other
 * kind of statement, and the two never combine.
 */
export type ExplainOptions = {
    readonly analyze?: boolean;
    readonly analyzeAndWrite?: boolean;
    readonly buffers?: boolean;
    readonly verbose?: boolean;
};
