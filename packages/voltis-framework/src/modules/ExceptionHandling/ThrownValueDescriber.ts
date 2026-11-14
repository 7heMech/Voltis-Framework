/**
 * Turns whatever a piece of code threw into text, for a log entry, a
 * message or a stored failure, and never throws itself.
 *
 * JavaScript lets code throw any value, and not every value can be turned
 * into text: `String()` throws for an object with no prototype
 * (`Object.create(null)`), for one whose `toString()` throws, and for a
 * revoked proxy, which throws on every read, `instanceof` included. The
 * code describing a failure is the code handling it, so a value it cannot
 * describe must never become a second failure there: a worker that tried
 * to log such a job's failure would otherwise crash, and so would every
 * worker that reserved the job after it.
 *
 * Each reader answers what the plain expression it replaces answers for a
 * value that can be read (`messageOf()` an `Error`'s message, or
 * `String(value)`), and something honest for one that cannot: the value's
 * built-in description, such as `[object Object]`, marked as unreadable,
 * or, when even that cannot be read, `UNDESCRIBABLE_VALUE`.
 */
export class ThrownValueDescriber
{
    public static readonly displayName: string = "ThrownValueDescriber";

    /** The text for a value of which nothing at all can be read, such as a revoked proxy. */
    public static readonly UNDESCRIBABLE_VALUE: string = "[a thrown value that could not be described]";

    /**
     * An `Error`'s message, or the text of any other value, as
     * `error instanceof Error ? error.message : String(error)` would give.
     */
    public static messageOf(thrown: unknown): string
    {
        try
        {
            if (thrown instanceof Error)
            {
                const message: unknown = thrown.message;

                return typeof message === "string" ? message : String(message);
            }

            return String(thrown);
        }
        catch
        {
            return ThrownValueDescriber.unreadableValueTextOf(thrown);
        }
    }

    /** The value's text, as `String(thrown)` would give: an `Error`'s name and message. */
    public static textOf(thrown: unknown): string
    {
        try
        {
            return String(thrown);
        }
        catch
        {
            return ThrownValueDescriber.unreadableValueTextOf(thrown);
        }
    }

    /**
     * An `Error`'s stack, or `undefined` when the value is not an `Error`,
     * has no stack, or its stack cannot be read: the shape the platform
     * gives `Error.prototype.stack`.
     */
    public static stackOf(thrown: unknown): string | undefined
    {
        try
        {
            if (thrown instanceof Error)
            {
                const stack: unknown = thrown.stack;

                return typeof stack === "string" ? stack : undefined;
            }

            return undefined;
        }
        catch
        {
            // A stack that cannot be read is one there is none of: the
            // message, which every caller records beside it, still says
            // what failed.
            return undefined;
        }
    }

    /**
     * An `Error`'s `cause`, or `undefined` when the value is not an
     * `Error`, has none, or the read throws.
     */
    public static causeOf(thrown: unknown): unknown
    {
        try
        {
            return thrown instanceof Error ? thrown.cause : undefined;
        }
        catch
        {
            // A cause that cannot be read is one there is none of: the
            // failure itself is still described beside it.
            return undefined;
        }
    }

    /**
     * The value's constructor, for naming its class, or `undefined` when
     * it has none or the read throws, as a getter or a revoked proxy can.
     */
    public static constructorOf(thrown: unknown): unknown
    {
        if (typeof thrown !== "object" || thrown === null)
        {
            return undefined;
        }

        try
        {
            return Reflect.get(thrown, "constructor");
        }
        catch
        {
            // A class that cannot be read is named as unknown by the
            // caller; the message beside it still says what failed.
            return undefined;
        }
    }

    /**
     * The built-in description `Object.prototype.toString` gives, such as
     * `[object Object]`, which reads `Symbol.toStringTag` and nothing the
     * value's own `toString()` does, marked so a reader knows it is not
     * the value's own text.
     */
    private static unreadableValueTextOf(thrown: unknown): string
    {
        try
        {
            return `${Object.prototype.toString.call(thrown)} (its own text could not be read)`;
        }
        catch
        {
            return ThrownValueDescriber.UNDESCRIBABLE_VALUE;
        }
    }
}
