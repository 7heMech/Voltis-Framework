import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * What the store records of a schedule entry's runs:
 *
 * - `none`: no worker has seen the entry yet, so it has no record.
 * - `recorded`: the last run a worker queued was due at `lastRunDueAt`.
 * - `unreadable`: it has a record whose time no date can hold, which only
 *   someone editing the row could have written.
 */
export type ScheduledRunRecord =
    | { readonly state: "none" }
    | { readonly state: "recorded"; readonly lastRunDueAt: Instant }
    | { readonly state: "unreadable" };
