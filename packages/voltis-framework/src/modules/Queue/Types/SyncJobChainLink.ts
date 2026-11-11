/**
 * Where the calling code runs in a chain of sync jobs: the jobs it runs
 * inside, and what the innermost of them has heard reported.
 */
export type SyncJobChainLink = {
    /** The jobs the calling code runs inside, oldest first, by name. */
    readonly jobNames: readonly string[];

    /**
     * The failures the sync jobs the innermost job queued have reported,
     * so that job, failing on the same error, does not report it again.
     * `null` outside any sync job, where no job's chain decides.
     */
    readonly failuresReportedToInnermostJob: WeakSet<object> | null;
};
