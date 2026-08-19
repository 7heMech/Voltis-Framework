import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * What a `DriverConnection.execute(...)` call hands back —
 * typed rows plus the server-reported affected count.
 *
 * `affectedCount` is `number | null`, never a defaulted `0`: absence
 * must not encode meaning. `null` means this statement class reports
 * no count at all (`CREATE INDEX`, `ALTER`, …); `0` is a genuine
 * "zero rows affected" answer from the server. The two are different
 * answers and callers may branch on the difference.
 */
export type DriverQueryResult = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number | null;
};
