// Composed over `queue-live-app` as `modules/BundleProbe/Interface/Middleware/ReadOnlyMarkLookalikeMiddleware.ts`.
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * A middleware of the app's own that carries the readable name of the
 * framework's read-only mark, `AllowWhileImpersonatingMiddleware`, and
 * is not that class. A minified build renames every class, so the only
 * name a lookup by name could still read there is this `displayName`.
 * A route carrying this class must be refused in read-only mode like any
 * unmarked route, which shows the loader finds the mark by the class
 * itself and never by a name. It does nothing when it runs.
 */
export class ReadOnlyMarkLookalikeMiddleware extends Middleware
{
    public static readonly displayName: string = "AllowWhileImpersonatingMiddleware";

    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}
