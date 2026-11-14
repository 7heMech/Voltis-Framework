import type { QueueStatusSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";

/**
 * What a read of the supervisor's status file found:
 *
 * - `missing`: there is no status file. A supervisor that stopped its
 *   workers removed it, or none was ever started.
 * - `unreadable`: a file is there, but it is not a snapshot a supervisor
 *   writes: its bytes are not UTF-8, its text is not JSON, or a field is
 *   missing or outside its domain. `reason` says which, such as "its
 *   'workers[0].pid' is missing", and the commands show it after "The
 *   status file at <path> cannot be read:". Nothing in such a file can
 *   be acted on, and it is no sign that a supervisor removed its file.
 * - `read`: the snapshot, rebuilt from the fields judged.
 */
export type QueueStatusFileReading =
    | { readonly outcome: "missing" }
    | { readonly outcome: "unreadable"; readonly reason: string }
    | { readonly outcome: "read"; readonly snapshot: QueueStatusSnapshot };
