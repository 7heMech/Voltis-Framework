import type { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceFactory } from "@voltis/modules/Container/Types/ServiceFactory";

/**
 * A single entry in the framework factory registry, representing one framework-owned
 * service that is produced on demand by a factory function rather than held as a
 * pre-built singleton instance.
 */
export type FrameworkFactoryEntry = {
    readonly typeName: string;
    readonly factory: ServiceFactory;
    readonly lifetime: Lifetime;
};

/**
 * Holds framework-owned factory bindings for services that need transient, singleton,
 * or request-scoped lifetime management rather than being pre-built and stored as a
 * singleton instance in {@link FrameworkInstanceRegistry}.
 *
 * Every entry is keyed by an explicit `typeName` string that matches the TypeScript
 * class name as it appears in userland type annotations (e.g. `'DatabaseConnection'`).
 * Framework registration does not use AST scanning; only userland sources are compiled
 * into dependency metadata. There, constructor parameter types become stable string names
 * (`declaredTypeName`) that must match this `typeName` so auto-injection can resolve the
 * factory after minification — unlike `constructor.name`, which bundlers may mangle.
 *
 * Only {@link ServiceContainer}'s `registerFramework*Factory` methods may call
 * `register` on this class. Userland code and framework module files interact with
 * framework services through the container's public API only.
 */
export class FrameworkFactoryRegistry
{
    private readonly entriesByTypeName: Map<string, FrameworkFactoryEntry>;

    public constructor()
    {
        this.entriesByTypeName = new Map();
    }

    public register(typeName: string, factory: ServiceFactory, lifetime: Lifetime): void
    {
        if (this.entriesByTypeName.has(typeName))
        {
            throw new Error(
                `Framework factory registry already has an entry registered under the type name '${typeName}'. ` +
                `Each framework service type name may only be registered once. ` +
                `If you intended to replace an existing factory, remove the original registration first.`
            );
        }

        this.entriesByTypeName.set(typeName, { typeName, factory, lifetime });
    }

    public findByTypeName(typeName: string): FrameworkFactoryEntry | undefined
    {
        return this.entriesByTypeName.get(typeName);
    }

    public hasTypeName(typeName: string): boolean
    {
        return this.entriesByTypeName.has(typeName);
    }
}
