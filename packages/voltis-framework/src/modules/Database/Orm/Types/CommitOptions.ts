import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

/** Options for `commit(options)`. */
export type CommitOptions = {
    /**
     * Application events to deliver once the commit's writes stand,
     * after the domain events it releases: an array, or a function
     * called once the writes stand, so an id the database assigned is
     * readable. Inside a transaction they are delivered after its
     * outermost COMMIT, and a rollback of the work drops them. A
     * failure follows `database.transactions.afterCommitHookFailure`,
     * since the writes have stood. An array holding a domain event, or
     * anything that is not an event, is refused before any SQL.
     */
    readonly events?: readonly DispatchableEvent[] | (() => readonly DispatchableEvent[]);
};
