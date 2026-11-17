import { JobError } from "@voltis/modules/Job/Errors/JobError";
import type { JobPayloadRefusalReason } from "@voltis/modules/Job/Types/JobPayloadRefusalReason";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";

/**
 * Thrown when a job's payload, or an event queued for a listener, cannot
 * be carried, naming where in it and why, never the value itself.
 */
export class JobPayloadError extends JobError
{
    public static override readonly displayName: string = "JobPayloadError";

    public override readonly code = "job-payload-invalid" as const;

    /**
     * Where in the payload or the event, such as `payload.user.tags[2]` or
     * `UserRegisteredEvent.user`.
     */
    public readonly path: string;

    public readonly reason: JobPayloadRefusalReason;

    /** What carried the value: a job's payload, or an event queued for a listener. */
    public readonly kind: QueuedWorkKind;

    public constructor(path: string, reason: JobPayloadRefusalReason, kind: QueuedWorkKind, options?: { cause?: unknown })
    {
        super(`${JobPayloadError.describeCarrier(kind)} cannot carry ${path}: ${JobPayloadError.describe(reason, kind)}`, options);
        this.name = "JobPayloadError";
        this.path = path;
        this.reason = reason;
        this.kind = kind;
    }

    private static describeCarrier(kind: QueuedWorkKind): string
    {
        switch (kind)
        {
            case "job":
            case "framework":
                return "A job's payload";
            case "listener":
                return "An event queued for a listener";
        }
    }

    private static describe(reason: JobPayloadRefusalReason, kind: QueuedWorkKind): string
    {
        const receiver = kind === "listener" ? "the listener" : "the job";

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
                return `it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object inside ${receiver}.`;
            case "request-owned":
                return (
                    "it is an object the ORM handed out, which belongs to the request that read it. Carry its id " +
                    `and load it inside ${receiver}, or carry a plain copy from copyOf().`
                );
            case "cycle":
                return "it refers back to itself.";
            case "too-deep":
                return "it is nested too deeply to store.";
            case "sparse-array":
                return "it is an array with holes, which JSON would turn into nulls.";
            case "array-property":
                return "it is an array with properties of its own beside its elements, which JSON would drop.";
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
            case "malformed-event":
                return "it is not in the form the queue stores an event in, so other code wrote it or it was edited by hand.";
        }
    }
}
