import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";

export class MiddlewareGlobalRegistry
{
    private readonly beforeMiddlewareReferences: MiddlewareReference[] = [];
    private readonly afterMiddlewareReferences: MiddlewareReference[] = [];
    private registeredMiddlewareCount: number = 0;

    public registerBeforeMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        for (const middlewareReference of middlewareReferences)
        {
            this.ensureMiddlewareIsNotAlreadyRegistered(middlewareReference);
            this.beforeMiddlewareReferences.push(middlewareReference);
            this.registeredMiddlewareCount++;
        }

        return this;
    }

    public registerAfterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        for (const middlewareReference of middlewareReferences)
        {
            this.ensureMiddlewareIsNotAlreadyRegistered(middlewareReference);
            this.afterMiddlewareReferences.push(middlewareReference);
            this.registeredMiddlewareCount++;
        }

        return this;
    }

    /**
     * How many middleware have been registered, before and after together.
     * It only ever grows, so a stack built from this registry is still
     * current while the count is the one it was built at.
     */
    public get registrationCount(): number
    {
        return this.registeredMiddlewareCount;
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
        const middlewareIdentity = resolveMiddlewareIdentity(middlewareReference);

        const allRegistered = [
            ...this.beforeMiddlewareReferences,
            ...this.afterMiddlewareReferences,
        ];

        const isDuplicate = allRegistered.some(
            (registered) => resolveMiddlewareIdentity(registered) === middlewareIdentity
        );

        if (isDuplicate)
        {
            const middlewareDescription = typeof middlewareIdentity === "function"
                ? readConstructorName(middlewareIdentity)
                : "the provided middleware instance";

            throw new Error(
                `Global middleware ${middlewareDescription} has already been registered and cannot be registered again.`
            );
        }
    }
}
