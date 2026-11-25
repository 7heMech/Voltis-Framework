import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import type { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * A mail class as `send()` and `queue()` take it: the class itself, which
 * the container builds, never an instance, with the statics it may
 * declare for when it is queued. A static a class does not declare is
 * left to the next layer.
 */
export type MailClass<PropsType extends object = object> = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `unknown[]` would reject every class with a typed constructor parameter.
    new (...constructorArguments: any[]): MailMessage<PropsType>;
    readonly queue?: string;
    readonly connection?: string;
    readonly maxAttempts?: number;
    readonly timeout?: Duration | null;
    readonly backoff?: Backoff;
    readonly delay?: Duration;
};
