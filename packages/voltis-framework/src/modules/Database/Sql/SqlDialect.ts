/**
 * The dialect seam beneath the SQL compilers — everything about
 * SQL-text emission that varies per database engine.
 * `PostgresDialect` (`$n` placeholders, `"ident"` double-quoting) is
 * the sole implementation; supporting MySQL means a dialect emitting
 * `?` placeholders and backtick identifiers here, plus a driver —
 * nothing between the compilers and the wire changes.
 */
export interface SqlDialect
{
    /** The bind placeholder for a 1-based parameter position (`$3`, `?`, …). */
    parameterPlaceholder(position: number): string;

    /**
     * Escape a (possibly dot-qualified) identifier for direct splicing
     * into SQL text. Throws `SqlCompilationError` for shapes the
     * engine cannot represent (e.g. an empty segment).
     */
    escapeIdentifier(name: string): string;
}
