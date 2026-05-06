/**
 * Read a human-readable name from a constructor for use in diagnostic
 * messages (error text, log entries).
 *
 * Tries `displayName` first — a string property that is preserved under
 * minification because minifiers only rename identifiers, not string
 * literals. If the class or function does not have `displayName` set, falls
 * back to the native `name` property (which is readable in development and
 * test builds but may be mangled in a minified production bundle).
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
    return obj.displayName ?? obj.name ?? "<anonymous>";
}
