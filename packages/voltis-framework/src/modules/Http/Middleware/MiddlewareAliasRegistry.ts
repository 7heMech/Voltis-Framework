import type { MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareAliasKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

export class MiddlewareAliasRegistry
{
    private readonly aliases: Map<string, MiddlewareReference> = new Map();
    private readonly aliasSources: Map<string, string> = new Map();

    public register(
        key: MiddlewareAliasKey,
        middlewareReference: MiddlewareReference,
        source: string
    ): void
    {
        if (this.aliases.has(key))
        {
            const existingSource = this.aliasSources.get(key)!;

            throw new Error(
                `Middleware alias "${key}" has already been registered and cannot be registered again.\n` +
                `  First registered in:     ${existingSource}\n` +
                `  Duplicate registered in: ${source}`
            );
        }

        this.aliases.set(key, middlewareReference);
        this.aliasSources.set(key, source);
    }

    public has(key: string): boolean
    {
        return this.aliases.has(key);
    }

    public get(key: string): MiddlewareReference | undefined
    {
        return this.aliases.get(key);
    }
}
