import type { QueueOptions } from "#voltis/modules/Queue/Types/QueueOptions";

/**
 * What follows the job class in a `queue()` call: its payload, required
 * unless the job takes none, then its options. `NoInfer` keeps the payload
 * type to what the job class declares, since otherwise the argument would
 * widen it: a job with no payload would accept any.
 */
export type QueueArguments<PayloadType> = [PayloadType] extends [null]
    ? [payload?: null, options?: QueueOptions]
    : [payload: NoInfer<PayloadType>, options?: QueueOptions];
