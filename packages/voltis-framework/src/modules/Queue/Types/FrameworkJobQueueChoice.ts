/**
 * Which queue one of the framework's own jobs goes on:
 *
 * - `framework-queue`: the queue the framework keeps for its own jobs,
 *   which every worker serves. A job on it may not name a queue.
 * - `application-queue`: a queue of the application's, chosen as an
 *   application's job's is: by the call, then the job's class, then
 *   `queue.defaultQueue`. It is for work the application asked for, such
 *   as a queued mail, which belongs where the application's workers
 *   expect it.
 */
export type FrameworkJobQueueChoice = "framework-queue" | "application-queue";
