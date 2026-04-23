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

    public constructor()
    {
        this.instancesByConstructor = new Map();
        this.instancesByTypeName = new Map();
    }

    public register<InstanceType extends object>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        instance: InstanceType
    ): void
    {
        if (this.instancesByConstructor.has(frameworkConstructor))
        {
            throw new Error(
                `Framework instance registry already has an instance registered for '${frameworkConstructor.name}'.`
            );
        }

        // Two distinct framework constructors can share the same `.name` (e.g. two
        // different classes both named 'Router' loaded from different bundles, or a
        // post-build minifier that collapses class names). Without this guard the
        // second registration would pass the constructor-identity check above, then
        // silently overwrite `instancesByTypeName` — leaving `instancesByConstructor`
        // holding both entries while `findByTypeName` only sees the last one. That
        // asymmetry makes `findByConstructor` and `findByTypeName` return different
        // instances for the same logical service. Fail loudly at the registration
        // call site instead so the ambiguity is obvious.
        if (this.instancesByTypeName.has(frameworkConstructor.name))
        {
            throw new Error(
                `Framework instance registry already has an instance registered under the type name '${frameworkConstructor.name}' ` +
                `(from a different constructor reference). Two distinct framework classes sharing the same .name cannot both be ` +
                `registered — type-name lookup would become ambiguous. Rename one of the classes so its .name is unique.`
            );
        }

        this.instancesByConstructor.set(frameworkConstructor, instance);
        this.instancesByTypeName.set(frameworkConstructor.name, instance);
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
}
