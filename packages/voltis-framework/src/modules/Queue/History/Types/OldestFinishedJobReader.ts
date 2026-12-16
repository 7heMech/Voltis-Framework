import type { DatabaseJobHistory } from "#voltis/modules/Queue/History/DatabaseJobHistory";

/**
 * What telling that pruning has fallen behind reads of a connection's job
 * history: the age of its oldest finished job. A starting worker reads
 * nothing else of it.
 */
export type OldestFinishedJobReader = Pick<DatabaseJobHistory, "oldestFinishedJobAgeMs">;
