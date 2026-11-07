import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { JobReservation } from "@voltis/modules/Queue/Types/JobReservation";

/**
 * What a worker got when it asked for a job:
 *
 * - `none`: no job is ready.
 * - `reserved`: a job, now held.
 * - `invalid`: a row now held whose fields are outside their domains, so it
 *   cannot run, and only a person editing the row could have made it so. The
 *   worker fails it through the lease, so it reaches `failed_jobs` rather than
 *   staying stuck. `problem` names its columns, never their values.
 */
export type ReservationResult =
    | { readonly outcome: "none" }
    | { readonly outcome: "reserved"; readonly reservation: JobReservation }
    | { readonly outcome: "invalid"; readonly lease: JobLease; readonly problem: string };
