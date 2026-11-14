/**
 * How the job runtime recognises its classes and values without
 * `instanceof`. The `Job` base carries a static brand, and statics are
 * inherited, so every subclass carries it too. A `Symbol.for` key, so the
 * framework bundle and a dynamically-imported workspace copy agree on it.
 * A worker checks the brand before it runs a class named by a queued row,
 * since a symbol-keyed static cannot arrive in data.
 *
 * Not exported from the module's barrel: the classes that carry a brand
 * import it.
 */
export abstract class JobProtocol
{
    public static readonly displayName: string = "JobProtocol";

    /** Carried by `Job`, so by every job class. */
    public static readonly JOB_BRAND: unique symbol = Symbol.for("voltis.framework.JobProtocol.job");

    /**
     * Carried by every `Backoff`, which a config file may build from
     * another bundle copy.
     */
    public static readonly BACKOFF_BRAND: unique symbol = Symbol.for("voltis.framework.JobProtocol.backoff");

    /** Whether `value` is a job class: `Job` or a subclass of it. */
    public static isJobClass(value: unknown): boolean
    {
        return typeof value === "function" && Reflect.get(value, JobProtocol.JOB_BRAND) === true;
    }

    /**
     * A job's name, from the class key it is queued under: a key ends in
     * the name the source declares, which minification does not touch.
     */
    public static jobNameOf(jobClassKey: string): string
    {
        return jobClassKey.slice(jobClassKey.lastIndexOf("#") + 1);
    }
}
