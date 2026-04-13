import {
    resolveMiddlewareClass,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

export class MiddlewareGlobalRegistry
{
    private readonly beforeMiddlewareReferences: MiddlewareReference[] = [];
    private readonly afterMiddlewareReferences: MiddlewareReference[] = [];

    public registerBeforeMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        for (const middlewareReference of middlewareReferences)
        {
            this.ensureMiddlewareIsNotAlreadyRegistered(middlewareReference);
            this.beforeMiddlewareReferences.push(middlewareReference);
        }

        return this;
    }

    public registerAfterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        for (const middlewareReference of middlewareReferences)
        {
            this.ensureMiddlewareIsNotAlreadyRegistered(middlewareReference);
            this.afterMiddlewareReferences.push(middlewareReference);
        }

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

    private ensureMiddlewareIsNotAlreadyRegistered(middlewareReference: MiddlewareReference): void
    {
        const middlewareClass = resolveMiddlewareClass(middlewareReference);

        const allRegistered = [
            ...this.beforeMiddlewareReferences,
            ...this.afterMiddlewareReferences,
        ];

        const isDuplicate = allRegistered.some(
            (registered) => resolveMiddlewareClass(registered) === middlewareClass
        );

        if (isDuplicate)
        {
            throw new Error(
                `Global middleware ${middlewareClass.name} has already been registered and cannot be registered again.`
            );
        }
    }
}
