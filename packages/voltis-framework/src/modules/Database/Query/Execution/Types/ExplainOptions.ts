/** What `explain()` takes: the `EXPLAIN` options the parsed plan supports; `analyze` executes the statement and is refused on a write. */
export type ExplainOptions = {
    readonly analyze?: boolean;
    readonly buffers?: boolean;
    readonly verbose?: boolean;
};
