/**
 * Which queues a worker takes jobs from: all of them, oldest first, or the
 * named ones, in priority order.
 */
export type QueueSelection =
    | { readonly kind: "every-queue" }
    | { readonly kind: "named"; readonly queues: readonly string[] };
