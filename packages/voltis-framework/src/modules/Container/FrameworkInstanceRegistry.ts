import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * Holds pre-built framework-owned singleton instances that are registered
 * directly by the kernel at boot (e.g. Router, MiddlewareGlobalRegistry).
 *
 * This registry only ever stores already-constructed instances — it does
 * not support transient or request-scoped lifetimes. Each registered entry
 * is effectively a singleton, shared for the whole application lifetime.
 *
 * Userland bindings and auto-resolved classes live in the main container
 * bindings/dependency map, not here.
 */
export class FrameworkInstanceRegistry
{
    private readonly instancesByConstructor: Map<ServiceConstructor, unknown>;
    private readonly instancesByTypeName: Map<string, unknown>;
    /**
     * The resolved `typeName` string used when each constructor was first registered.
     * Used only for diagnostics when the same constructor is registered twice with
     * different explicit `typeName` values (or once explicit and once via `.name`).
     */
    private readonly registeredTypeNameByConstructor: Map<ServiceConstructor, string>;

    public constructor()
    {
        this.instancesByConstructor = new Map();
        this.instancesByTypeName = new Map();
        this.registeredTypeNameByConstructor = new Map();
    }

    /**
     * Register a framework-owned singleton.
     *
     * `typeName` is the string under which userland parameter-type-based injection
     * will resolve this instance (e.g. a controller declaring `private router: Router`
     * triggers a lookup of `findByTypeName("Router")`). When omitted, defaults to
     * `frameworkConstructor.name`.
     *
     * Always supply `typeName` explicitly when registering from framework boot code
     * (e.g. `Kernel.registerFrameworkSingletons`). String literals are preserved
     * through bundling and minification, whereas `frameworkConstructor.name` is
     * mangled by name-mangling minifiers — making the default fallback unsafe
     * for production bundles. The default exists purely to keep ad-hoc test
     * registrations ergonomic.
     */
    public register<InstanceType extends object>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        instance: InstanceType,
        typeName?: string
    ): void
    {
        const resolvedTypeName = typeName ?? frameworkConstructor.name;

        if (this.instancesByConstructor.has(frameworkConstructor))
        {
            const typeNameFromFirstRegistration =
                this.registeredTypeNameByConstructor.get(frameworkConstructor) ??
                "(internal error: missing prior type name)";

            throw new Error(
                "Framework instance registry already has an instance registered for this constructor. " +
                `It was first registered under the type name '${typeNameFromFirstRegistration}'. ` +
                `This register() call used '${resolvedTypeName}'. ` +
                "Each framework constructor may only be registered once."
            );
        }

        // Two distinct framework constructors can share the same registered type
        // name — either because two distinct classes both happen to be named the
        // same, or because a post-build minifier collapsed their `.name`. Without
        // this guard the second registration would pass the constructor-identity
        // check above, then silently overwrite `instancesByTypeName` — leaving
        // `instancesByConstructor` holding both entries while `findByTypeName`
        // only sees the last one. That asymmetry makes `findByConstructor` and
        // `findByTypeName` return different instances for the same logical
        // service. Fail loudly at the registration call site instead so the
        // ambiguity is obvious.
        if (this.instancesByTypeName.has(resolvedTypeName))
        {
            throw new Error(
                `Framework instance registry already has an instance registered under the type name '${resolvedTypeName}' ` +
                `(from a different constructor reference). Two distinct framework classes sharing the same type name cannot both be ` +
                `registered — type-name lookup would become ambiguous. Rename one of the classes or supply a distinct typeName when registering.`
            );
        }

        this.instancesByConstructor.set(frameworkConstructor, instance);
        this.instancesByTypeName.set(resolvedTypeName, instance);
        this.registeredTypeNameByConstructor.set(frameworkConstructor, resolvedTypeName);
    }

    public findByConstructor(serviceConstructor: ServiceConstructor): unknown
    {
        if (this.instancesByConstructor.has(serviceConstructor))
        {
            return this.instancesByConstructor.get(serviceConstructor);
        }

        return undefined;
    }

    public findByTypeName(typeName: string): unknown
    {
        if (this.instancesByTypeName.has(typeName))
        {
            return this.instancesByTypeName.get(typeName);
        }

        return undefined;
    }

    public hasConstructor(serviceConstructor: ServiceConstructor): boolean
    {
        return this.instancesByConstructor.has(serviceConstructor);
    }

    public hasTypeName(typeName: string): boolean
    {
        return this.instancesByTypeName.has(typeName);
    }

    /**
     * Release every registered framework instance — the container's
     * `dispose()` calls this during graceful shutdown. Registration
     * metadata is gone with the instances; a disposed container is not
     * expected to serve resolutions again.
     */
    public clear(): void
    {
        this.instancesByConstructor.clear();
        this.instancesByTypeName.clear();
        this.registeredTypeNameByConstructor.clear();
    }
}
