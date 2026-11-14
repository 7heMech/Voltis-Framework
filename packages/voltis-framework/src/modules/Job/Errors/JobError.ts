/**
 * The base for the Job module's errors: something the job runtime could
 * not do, such as run a class that is not a job or carry a payload a
 * queue cannot store. They extend `Error`, not an exception family: each
 * is a mechanism failure, not a business rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a
 * stable machine-readable identifier. Catch the whole family with
 * `{ exceptions: [JobError], handler }`.
 */
export abstract class JobError extends Error
{
    public static readonly displayName: string = "JobError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "JobError";
    }
}
