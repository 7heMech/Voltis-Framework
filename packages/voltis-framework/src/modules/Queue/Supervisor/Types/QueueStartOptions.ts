/**
 * What `queue:start` was asked to run, recorded in the status file so
 * `queue:restart` can start the same again.
 */
export type QueueStartOptions = {
    /** How many workers the supervisor keeps running. */
    readonly workers: number;

    /** The `--connection` each worker is given, or `null` for the default connection. */
    readonly connection: string | null;

    /** The `--queue` list each worker is given, comma-separated, or `null` for every queue. */
    readonly queues: string | null;

    /** The `--max-jobs` each worker is given, or `null` for no limit. */
    readonly maxJobs: number | null;

    /** The `--max-seconds` each worker is given, or `null` for no limit. */
    readonly maxSeconds: number | null;
};
