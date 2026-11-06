import { JobError } from "@voltis/modules/Job/Errors/JobError";
import type { JobPayloadRefusalReason } from "@voltis/modules/Job/Types/JobPayloadRefusalReason";

/**
 * Thrown when a job's payload cannot be carried, naming where in the
 * payload and why, never the value itself.
 */
export class JobPayloadError extends JobError
{
    public static override readonly displayName: string = "JobPayloadError";

    public override readonly code = "job-payload-invalid" as const;

    /** Where in the payload, such as `payload.user.tags[2]`. */
    public readonly path: string;

    public readonly reason: JobPayloadRefusalReason;

    public constructor(path: string, reason: JobPayloadRefusalReason, options?: { cause?: unknown })
    {
        super(`A job's payload cannot carry ${path}: ${JobPayloadError.describe(reason)}`, options);
        this.name = "JobPayloadError";
        this.path = path;
        this.reason = reason;
    }

    private static describe(reason: JobPayloadRefusalReason): string
    {
        switch (reason)
        {
            case "undefined":
                return "it is undefined. Leave the key out, or use null.";
            case "not-finite":
                return "it is NaN or an infinity, which JSON cannot hold.";
            case "bigint":
                return "it is a bigint, which JSON cannot hold. Send it as a string.";
            case "date":
                return "it is a Date. Send an Instant instead.";
            case "collection":
                return "it is a Map or a Set. Send an array or a plain object instead.";
            case "function":
                return "it is a function.";
            case "symbol":
                return "it is a symbol.";
            case "class-instance":
                return "it is a class instance. Send plain data, and rebuild the object inside the job.";
            case "request-owned":
                return (
                    "it is an object the ORM handed out, which belongs to the request that read it. Send its id " +
                    "and load it inside the job, or send a plain copy from copyOf()."
                );
            case "cycle":
                return "it refers back to itself.";
            case "too-deep":
                return "it is nested too deeply to store.";
            case "sparse-array":
                return "it is an array with holes, which JSON would turn into nulls.";
            case "symbol-key":
                return "it has a symbol key, which JSON would drop.";
            case "accessor":
                return "it is a getter or a setter. Send the value itself.";
            case "lone-surrogate":
                return "it holds a lone surrogate, half of a UTF-16 pair, which has no UTF-8 form.";
            case "nul":
                return "it holds a NUL character, which the database cannot store in a document.";
            case "dangerous-key":
                return "it has a prototype-polluting key, an own __proto__ or a constructor.prototype.";
            case "reserved-key":
                return "it uses a key reserved for tagging temporal values.";
            case "unknown-tag":
                return "it has a tag this code does not know, so a newer process may have queued it.";
            case "malformed-temporal":
                return "it is a temporal value this code cannot read.";
        }
    }
}
