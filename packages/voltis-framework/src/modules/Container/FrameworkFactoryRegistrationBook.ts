import type { FrameworkFactoryEntry } from "#voltis/modules/Container/FrameworkFactoryRegistry";
import { FrameworkFactoryRegistry } from "#voltis/modules/Container/FrameworkFactoryRegistry";
import type { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceFactory } from "#voltis/modules/Container/Types/ServiceFactory";

/**
 * The single authoritative source of truth for all framework factory service registrations.
 *
 * Owns two tightly coupled structures internally:
 * - a {@link FrameworkFactoryRegistry} keyed by `typeName` (the stable string used by
 *   userland type annotations and the auto-injection system)
 * - a constructor-to-typeName map that lets the container resolve a factory service when
 *   the caller passes a constructor reference instead of a string token (minification-safe
 *   because the constructor reference is the actual class identity, not its `.name`)
 *
 * All writes go through a single `register()` method, so the two structures stay in sync
 * by construction. Callers that used to hold a separate `frameworkFactoryRegistry` and
 * `frameworkConstructorTypeNames` receive this book instead; they read from it via the
 * typed query methods below.
 */
export class FrameworkFactoryRegistrationBook
{
    private readonly factoryRegistry: FrameworkFactoryRegistry;
    private readonly constructorTypeNames: Map<ServiceConstructor, string>;

    public constructor()
    {
        this.factoryRegistry = new FrameworkFactoryRegistry();
        this.constructorTypeNames = new Map();
    }

    /**
     * Register a framework factory service under both its `typeName` and its constructor
     * reference. Throws if either the constructor or the `typeName` is already registered.
     */
    public register(
        frameworkConstructor: ServiceConstructor,
        typeName: string,
        factory: ServiceFactory,
        lifetime: Lifetime
    ): void
    {
        if (this.constructorTypeNames.has(frameworkConstructor))
        {
            const existingTypeName = this.constructorTypeNames.get(frameworkConstructor) ?? "(unknown)";

            throw new Error(
                `Cannot register framework factory for type name '${typeName}' — ` +
                `this constructor is already registered as a framework factory service under type name '${existingTypeName}'. ` +
                `Each framework constructor may only be registered once.`
            );
        }

        // Delegates duplicate-typeName detection to FrameworkFactoryRegistry.register,
        // which throws if the typeName is already present.
        this.factoryRegistry.register(typeName, factory, lifetime);
        this.constructorTypeNames.set(frameworkConstructor, typeName);
    }

    public findByTypeName(typeName: string): FrameworkFactoryEntry | undefined
    {
        return this.factoryRegistry.findByTypeName(typeName);
    }

    public hasTypeName(typeName: string): boolean
    {
        return this.factoryRegistry.hasTypeName(typeName);
    }

    /**
     * Look up a factory entry by the constructor reference that was supplied at registration
     * time. Returns `undefined` if no factory has been registered for this constructor.
     */
    public findByConstructor(frameworkConstructor: ServiceConstructor): FrameworkFactoryEntry | undefined
    {
        const typeName = this.constructorTypeNames.get(frameworkConstructor);

        if (typeName === undefined)
        {
            return undefined;
        }

        return this.factoryRegistry.findByTypeName(typeName);
    }

    public hasConstructor(frameworkConstructor: ServiceConstructor): boolean
    {
        return this.constructorTypeNames.has(frameworkConstructor);
    }

    /**
     * Returns the `typeName` that was used when this constructor was registered, or
     * `undefined` if the constructor has not been registered.
     */
    public findTypeNameByConstructor(frameworkConstructor: ServiceConstructor): string | undefined
    {
        return this.constructorTypeNames.get(frameworkConstructor);
    }
}
