/**
 * Why a module's `schedule()` hook, or one entry it declared, was refused
 * at boot:
 *
 * - `unqueueable-job`: the queue refused the job: its class could not be
 *   found again by a worker, one of its options is outside its domain or
 *   names an unknown connection, or its payload cannot be carried.
 * - `no-frequency`: the entry was given no frequency, so it would never
 *   run.
 * - `second-frequency`: the entry was given a frequency twice.
 * - `invalid-time`: a time of day, minute, weekday, day of the month or
 *   month outside its range, or a list of them that is empty or gives one
 *   twice.
 * - `invalid-expression`: a cron expression that cannot be read.
 * - `invalid-timezone`: a time zone that is not a known IANA zone, or
 *   none given where the application declares no default.
 * - `second-timezone`: the entry was given a time zone twice.
 * - `no-future-run`: an expression that never comes due, such as the
 *   30th of February.
 * - `duplicate-entry`: the same job, payload, connection, frequency and
 *   time zone, declared twice.
 * - `async-schedule-hook`: a `schedule()` hook that returned a promise.
 *   Registration closes once every hook has returned.
 * - `registration-closed`: a schedule kept past its module's hook and
 *   used after registration closed.
 * - `no-queue`: an entry in an application booted without the Queue
 *   module, where nothing would run it.
 */
export type ScheduleDefinitionReason =
    | "unqueueable-job"
    | "no-frequency"
    | "second-frequency"
    | "invalid-time"
    | "invalid-expression"
    | "invalid-timezone"
    | "second-timezone"
    | "no-future-run"
    | "duplicate-entry"
    | "async-schedule-hook"
    | "registration-closed"
    | "no-queue";
