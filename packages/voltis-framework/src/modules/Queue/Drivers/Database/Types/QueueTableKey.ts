/** The tables a database queue connection keeps, by their setting's name. */
export type QueueTableKey = "jobs" | "failed" | "finished" | "schedules";

export type ResolvedQueueTableNames = Readonly<Record<QueueTableKey, string>>;
