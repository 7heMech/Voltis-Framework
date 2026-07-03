/**
 * Stub for `create:middleware` — mirrors the canonical userland
 * middleware shape: extend `Middleware`, run work around `next()`.
 */
export const middlewareStub: string = `import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class {{ className }} extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // TODO: run pre-handling logic here.

        return next();
    }
}
`;
