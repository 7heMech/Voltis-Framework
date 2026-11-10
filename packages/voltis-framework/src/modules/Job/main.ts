// The job channel: what a job class reads and returns, how it retries, and
// how an application handles its failures. The `Job` base itself is on
// `voltis/application`, and queueing one is on `voltis/queue`.
export { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";
export type { JobContext } from "@voltis/modules/Job/JobContext";
export { JobOutcome } from "@voltis/modules/Job/JobOutcome";
export { Backoff } from "@voltis/modules/Job/Backoff";
export { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
export { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
export type {
    JobExceptionHandlerConstructor,
    JobExceptionHandlerMapping,
} from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
export type { JobClass } from "@voltis/modules/Job/Types/JobClass";

export { JobError } from "@voltis/modules/Job/Errors/JobError";
export { InvalidBackoffError } from "@voltis/modules/Job/Errors/InvalidBackoffError";
export { InvalidJobOutcomeError } from "@voltis/modules/Job/Errors/InvalidJobOutcomeError";
export { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
export { JobClassNotFoundError } from "@voltis/modules/Job/Errors/JobClassNotFoundError";
export { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
export { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
export { JobWorkerLostError } from "@voltis/modules/Job/Errors/JobWorkerLostError";
export type { WorkerLossReason } from "@voltis/modules/Job/Types/WorkerLossReason";
