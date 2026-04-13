import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

export class MiddlewareGlobalRegistry
{
    private readonly beforeMiddlewareReferences: MiddlewareReference[] = [];
    private readonly afterMiddlewareReferences: MiddlewareReference[] = [];

    public registerBeforeMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.beforeMiddlewareReferences.push(...middlewareReferences);
        return this;
    }

    public registerAfterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.afterMiddlewareReferences.push(...middlewareReferences);
        return this;
    }

    public get beforeMiddleware(): readonly MiddlewareReference[]
    {
        return [...this.beforeMiddlewareReferences];
    }

    public get afterMiddleware(): readonly MiddlewareReference[]
    {
        return [...this.afterMiddlewareReferences];
    }
}
