import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * What a `DriverConnection.execute(...)` call hands back —
 * typed rows plus the server-reported affected count and column
 * order.
 *
 * `affectedCount` is `number | null`, never a defaulted `0`: absence
 * must not encode meaning. `null` means this statement class reports
 * no count at all (`CREATE INDEX`, `ALTER`, …); `0` is a genuine
 * "zero rows affected" answer from the server. The two are different
 * answers and callers may branch on the difference.
 *
 * `columnNames` is the statement's own projection order, exactly as
 * the server reported it — the single-value reads (`value()`,
 * `scalar()`) index by `columnNames[0]`, because JavaScript object
 * key enumeration reorders integer-like names (`select "2024",
 * "2023"` enumerates ascending, not as projected) and is therefore
 * never "first column". Empty for statement classes that return no
 * row shape. One inherent object-row limit: DUPLICATE column names
 * appear here once per occurrence, but collapse to a single key in
 * each row object (last occurrence wins) — name columns distinctly
 * when the difference matters. The single-value reads refuse a
 * duplicated FIRST name (`AmbiguousColumnError`) rather than answer
 * with the wrong cell.
 */
export type DriverQueryResult = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number | null;
    readonly columnNames: readonly string[];
};
