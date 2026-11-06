import type { Job } from "@voltis/modules/Application/Job";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import type { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { JobExceptionHandlerConstructor } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";

/**
 * The constructor-with-statics shape of a job class as the runtime
 * consumes it: built by the container, never with literal arguments, so
 * the parameter list is a token-identity concern, as it is for a command.
 * A static a class does not declare is left to the next layer.
 */
export type JobClass<PayloadType = unknown> = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `unknown[]` would reject every class with a typed constructor parameter.
    new (...constructorArguments: any[]): Job<PayloadType>;
    readonly queue?: string;
    readonly connection?: string;
    readonly maxAttempts?: number;
    readonly timeout?: Duration | null;
    readonly backoff?: Backoff;
    readonly delay?: Duration;
    readonly onLeaseLost?: LeaseLost;
    readonly runOnce?: boolean;
    readonly exceptionHandler?: JobExceptionHandlerConstructor | null;
};
