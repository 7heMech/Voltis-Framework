/**
 * The symbols a request-owned object answers without the ownership check
 * its other properties make, since neither carries a value of the
 * object. `KEY`, answered `true` through the `has` and `get` traps, tells
 * such an object apart from a plain value. `REFUSAL_KEY`, answered
 * through the `get` trap, says whether the calling code may read it:
 * `null` when it may, or else the placeholder that names it, as
 * `console.log` prints it — `[a row of table 'posts', which belongs to
 * another request]`. Together they let code that must not read such an
 * object outside its request — the logger, capturing a log call's
 * context — copy it while the request runs, and name it otherwise, never
 * throwing.
 *
 * `Symbol.for` keys, so the framework bundle and a dynamically-imported
 * workspace copy agree on them; `Logging/LogContextCapture` reads the
 * same keys, through its own `Symbol.for`, since Logging imports nothing
 * from Database.
 */
export class RequestOwnedObjectMarker
{
    public static readonly displayName: string = "RequestOwnedObjectMarker";

    public static readonly KEY: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    public static readonly REFUSAL_KEY: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.refusal");

    /** Whether `value` is an object a request owns. */
    public static marks(value: unknown): value is object
    {
        return typeof value === "object" && value !== null && RequestOwnedObjectMarker.KEY in value;
    }
}
