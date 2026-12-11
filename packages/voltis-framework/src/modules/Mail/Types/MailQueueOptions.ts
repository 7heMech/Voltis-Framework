import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { Backoff } from "#voltis/modules/Job/Backoff";

/**
 * What one `queue()` call can say about its mail. Each takes precedence
 * over what the mail class declares, which takes precedence over the
 * `queue` block of `config/mail.ts`, then over `config/queue.ts`.
 */
export type MailQueueOptions = {
    /** How long the mail waits before it is sent. */
    readonly delay?: Duration;

    /** The queue the mail goes on. */
    readonly queue?: string;

    /** The queue connection the mail goes on: a name from `config/queue.ts`. */
    readonly connection?: string;

    /**
     * How many attempts the mail gets. One, the default, means it is
     * never sent twice. With more, a mail whose worker was lost just
     * after the mail server took it is sent again.
     */
    readonly maxAttempts?: number;

    /** How long the mail waits between attempts, when it has more than one. */
    readonly backoff?: Backoff;
};
