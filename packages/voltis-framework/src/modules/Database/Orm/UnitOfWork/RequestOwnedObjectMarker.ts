/**
 * The symbol a request-owned object answers `true` for, through its
 * `has` and `get` traps, without the ownership check its other
 * properties make: how code that must not read such an object outside
 * its request — the logger, capturing a log call's context — tells one
 * apart from a plain value and copies it while the request runs.
 *
 * A `Symbol.for` key, so the framework bundle and a dynamically-imported
 * workspace copy agree on one marker; `Logging/LogContextCapture` reads
 * the same key, through its own `Symbol.for`, since Logging imports
 * nothing from Database.
 */
export class RequestOwnedObjectMarker
{
    public static readonly displayName: string = "RequestOwnedObjectMarker";

    public static readonly KEY: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    /** Whether `value` is an object a request owns. */
    public static marks(value: unknown): value is object
    {
        return typeof value === "object" && value !== null && RequestOwnedObjectMarker.KEY in value;
    }
}
