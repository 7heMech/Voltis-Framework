/**
 * Read a human-readable name from a constructor for use in diagnostic
 * messages (error text, log entries).
 *
 * Tries an OWN `displayName` first — a string property that is preserved
 * under minification because minifiers only rename identifiers, not string
 * literals. Inherited `displayName` values are deliberately ignored: statics
 * are inherited, so a subclass that never declared its own would otherwise
 * report its BASE class's name in diagnostics (every userland handler
 * showing as its abstract base, for example). Without an own `displayName`,
 * falls back to the native `name` property (which is readable in
 * development and test builds but may be mangled in a minified production
 * bundle).
 *
 * To guarantee readable diagnostics in all environments, set a static
 * `displayName` property on exception and handler classes:
 *
 *   export class ValidationExceptionHandler extends HttpExceptionHandler
 *   {
 *       public static readonly displayName = "ValidationExceptionHandler";
 *   }
 *
 * In practice this is only necessary for production bundles that minify
 * class names. Development and test builds always produce readable names
 * from `constructor.name` without any extra work.
 */
export function readConstructorName(constructor: unknown): string
{
    if (constructor === null || constructor === undefined)
    {
        return "<anonymous>";
    }

    const obj = constructor as { displayName?: string; name?: string };

    try
    {
        const hasOwnDisplayName = (typeof constructor === "function" || typeof constructor === "object")
            && Object.hasOwn(constructor, "displayName");

        return (hasOwnDisplayName ? obj.displayName : undefined) ?? obj.name ?? "<anonymous>";
    }
    catch
    {
        // A diagnostic name must never become a failure of its own: a
        // `displayName` or `name` getter, or a revoked proxy, can throw
        // here, and the code asking is usually handling another failure.
        return "<anonymous>";
    }
}
