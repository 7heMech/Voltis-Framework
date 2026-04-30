import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * Ensures a framework service constructor is not registered twice as a factory-backed
 * service under different type names, and that registering a pre-built framework singleton
 * does not collide with an existing factory mapping for the same constructor reference.
 *
 * Lives in a dedicated class so {@link ServiceContainer} does not duplicate the same
 * `frameworkConstructorTypeNames` lookup and throw logic in two private methods.
 */
export class FrameworkFactoryConstructorCollisionGuard
{
    private readonly frameworkConstructorTypeNames: ReadonlyMap<ServiceConstructor, string>;

    public constructor(frameworkConstructorTypeNames: ReadonlyMap<ServiceConstructor, string>)
    {
        this.frameworkConstructorTypeNames = frameworkConstructorTypeNames;
    }

    /**
     * @param attemptedRegistrationKind — `"framework singleton"` or `"framework factory"` (verbatim in the thrown message).
     */
    public assertConstructorNotAlreadyMappedToFactory(
        frameworkConstructor: ServiceConstructor,
        typeName: string,
        attemptedRegistrationKind: "framework singleton" | "framework factory"
    ): void
    {
        if (!this.frameworkConstructorTypeNames.has(frameworkConstructor))
        {
            return;
        }

        const existingTypeName = this.frameworkConstructorTypeNames.get(frameworkConstructor) ?? "(unknown)";

        throw new Error(
            `Cannot register ${attemptedRegistrationKind} for type name '${typeName}' — ` +
            `this constructor is already registered as a framework factory service under type name '${existingTypeName}'. ` +
            `Each framework constructor may only be registered once.`
        );
    }
}
