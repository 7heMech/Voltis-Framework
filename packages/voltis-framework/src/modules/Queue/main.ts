// Static facade — for route closures and glue code with no base class or
// constructor to reach the queue through.
export { Queue } from "@voltis/modules/Queue/Queue";

// Manager — exposed for constructor injection
// (`constructor(private readonly queues: QueueManager)`). The same instance
// backs the facade, the helper and the bases' `queue()`.
export { QueueManager } from "@voltis/modules/Queue/QueueManager";

// Helper — mirror of `log()` / `hash()` / `events()`.
export { queue } from "@voltis/modules/Queue/Helpers/queue";

// Errors — `QueueError` is the family base; a single
// `{ exceptions: [QueueError], handler: ... }` mapping covers every failure.
export { QueueError } from "@voltis/modules/Queue/Errors/QueueError";
export { InvalidJobRowError } from "@voltis/modules/Queue/Errors/InvalidJobRowError";
export { LeaseThreadStartError } from "@voltis/modules/Queue/Errors/LeaseThreadStartError";
export { QueueClosedError } from "@voltis/modules/Queue/Errors/QueueClosedError";
export { QueueConfigInvalidError } from "@voltis/modules/Queue/Errors/QueueConfigInvalidError";
export { QueueConfigMissingError } from "@voltis/modules/Queue/Errors/QueueConfigMissingError";
export { QueueDriverNotWorkableError } from "@voltis/modules/Queue/Errors/QueueDriverNotWorkableError";
export { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
export { QueuePushInManualTransactionError } from "@voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
export { QueueStoreUnreachableError } from "@voltis/modules/Queue/Errors/QueueStoreUnreachableError";
export { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";
export { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
export { QueueWiringError } from "@voltis/modules/Queue/Errors/QueueWiringError";
export { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
export { SyncJobDepthExceededError } from "@voltis/modules/Queue/Errors/SyncJobDepthExceededError";
export { UnknownQueueConnectionError } from "@voltis/modules/Queue/Errors/UnknownQueueConnectionError";

// What `failed_jobs.failure_kind` holds, for a dashboard or an alert reading it.
export { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";

// Scheduling surfaces — what a module's schedule() hook receives, and the
// builder each entry hands back. Type-only: the framework builds them;
// userland only annotates its parameters.
export type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
export type { ScheduledJob } from "@voltis/modules/Queue/Scheduling/ScheduledJob";
export type { ScheduleDefinitionReason } from "@voltis/modules/Queue/Scheduling/Types/ScheduleDefinitionReason";

// Types a call and `config/queue.ts` are written against.
export type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";
export type { QueueArguments } from "@voltis/modules/Queue/Types/QueueArguments";
export type { QueueWiringReason } from "@voltis/modules/Queue/Types/QueueWiringReason";
export type {
    DatabaseQueueConnectionConfig,
    QueueConfigShape,
    QueueConnectionConfig,
    QueueFinishedJobsConfig,
    QueueJobDefaultsConfig,
    QueueTableNames,
    QueueWorkerConfig,
    SyncQueueConnectionConfig,
} from "@voltis/modules/Queue/Config/QueueConfig";
