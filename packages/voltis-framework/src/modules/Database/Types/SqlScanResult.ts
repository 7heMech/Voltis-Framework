/**
 * What `SqlLexer.scan()` surfaces from one pass over a statement's
 * text — everything the raw-SQL compiler needs to rewrite named
 * parameters and apply the returning-append rule without ever
 * misreading strings, comments, dollar-quotes, or casts.
 */
export type SqlScanResult = {
    /** Every `:name` bind candidate, in text order. */
    readonly namedParameters: readonly NamedParameterOccurrence[];

    /**
     * A `returning` keyword token exists at the TOP LEVEL — parenthesis
     * depth zero, outside strings, comments, and quoted runs. A
     * `returning` inside a CTE body (always parenthesised) or any other
     * parenthesised subexpression does not count: it is not the outer
     * statement's clause, so the `…Returning` verbs' append rule still
     * owes that statement its `returning *`.
     */
    readonly hasTopLevelReturningToken: boolean;

    /** A positional `$n` placeholder exists — named and positional modes must not mix. */
    readonly hasPositionalPlaceholder: boolean;

    /**
     * Every `$n` placeholder with its exact span, in text order — what
     * a debug renderer slices when it inlines values, so it never
     * re-parses digits and never touches a `$n` inside a string,
     * identifier, comment or dollar-quote (the scan already skipped
     * those). Recorded, not interpreted: the lexer only notes the span
     * of a token it consumes anyway.
     */
    readonly positionalPlaceholders: readonly PositionalPlaceholderOccurrence[];

    /**
     * A semicolon followed by meaningful content exists — the text
     * carries more than one statement. `execute()`'s real single-
     * statement enforcement is the SERVER's, via the pinned extended
     * protocol; this flag lets the fake driver mirror that rejection
     * so fake-based suites can never assert stacked behaviour that is
     * impossible on Postgres. A trailing semicolon (content-free tail)
     * is not a separator.
     */
    readonly hasStatementSeparator: boolean;

    /**
     * Index of the final semicolon when only whitespace and comments
     * follow it; `null` when the statement has no trailing semicolon.
     */
    readonly trailingSemicolonIndex: number | null;

    /**
     * The statement's top-level COMMAND keyword, lowercased — resolved
     * through any leading `with …` chain (CTE names, column lists and
     * SEARCH / CYCLE clauses are stepped over, so `with ins as (…)
     * select * from ins` resolves to `select`). `null` when no command
     * resolves (empty or comment-only text). The `…Returning` verbs'
     * append rule reads it alongside `hasTopLevelReturningToken`: a
     * select-natured statement cannot carry a RETURNING clause, so it
     * never receives the append.
     */
    readonly topLevelCommandKeyword: string | null;

    /**
     * The statement can leave the session's state DIFFERENT from its
     * post-establishment baseline — a non-`LOCAL` `SET`, any `CREATE
     * TEMP`/`TEMPORARY …` spelling (`OR REPLACE` and `pg_temp`
     * qualification included), `SELECT … INTO TEMP`/`pg_temp.…`,
     * `PREPARE`, `LISTEN`, `DECLARE`, or a state-remover (`RESET`,
     * `DISCARD`, `DEALLOCATE`, `UNLISTEN` — `RESET`/`DISCARD` can
     * revert the framework's own post-connect `search_path` below the
     * baseline). The pool's `resetSessionOnRelease: "auto"` mode
     * reads this to know which connections need a session reset
     * before re-entering circulation. Deliberately fail-safe in both
     * directions: a false positive costs one harmless reset round
     * trip; session effects produced INSIDE SQL function calls
     * (`select pg_advisory_lock(…)`, `set_config(…, …, false)`) and
     * QUOTED `"pg_temp"` qualifications are invisible to this scan
     * and stay documented as the `"always"` mode's territory.
     */
    readonly dirtiesSessionState: boolean;
};

/** One `:name` occurrence: the name and its exact span in the scanned text. */
export type NamedParameterOccurrence = {
    readonly name: string;

    /** Index of the leading `:`. */
    readonly startIndex: number;

    /** Index one past the name's final character. */
    readonly endIndex: number;
};

/** One `$n` occurrence: its 1-based index and its exact span in the scanned text. */
export type PositionalPlaceholderOccurrence = {
    readonly index: number;

    /** Index of the leading `$`. */
    readonly startIndex: number;

    /** Index one past the final digit. */
    readonly endIndex: number;
};
