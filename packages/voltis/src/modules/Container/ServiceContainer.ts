import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { InvocationParameterResolver } from "@voltis/modules/Container/InvocationParameterResolver";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { SingletonInstanceStore } from "@voltis/modules/Container/Lifetime/SingletonInstanceStore";
import { StructuralGraphValidator } from "@voltis/modules/Container/StructuralGraphValidator";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";

export type ServiceContainerOptions = {
    readonly basePath: string;
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
};

export class ServiceContainer
{
    private readonly basePath: string;
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly singletonInstanceStore: SingletonInstanceStore;
    private readonly dependencyResolver: DependencyResolver;
    private readonly invocationParameterResolver: InvocationParameterResolver;

    public constructor(options: ServiceContainerOptions)
    {
        this.basePath = options.basePath;
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.bindingRegistry = new BindingRegistry();
        this.frameworkInstanceRegistry = new FrameworkInstanceRegistry();
        this.singletonInstanceStore = new SingletonInstanceStore();
        this.dependencyResolver = new DependencyResolver({
            basePath: this.basePath,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            singletonInstanceStore: this.singletonInstanceStore,
        });
        this.invocationParameterResolver = new InvocationParameterResolver({
            dependencyResolver: this.dependencyResolver,
        });
    }

    public registerFrameworkSingleton<InstanceType extends object>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        instance: InstanceType
    ): this
    {
        this.frameworkInstanceRegistry.register(frameworkConstructor, instance);
        return this;
    }

    public bind<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.TRANSIENT,
        });
        return this;
    }

    public singleton<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.SINGLETON,
        });
        return this;
    }

    public transient<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        return this.bind(token, implementation);
    }

    public requestScoped<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.REQUEST_SCOPED,
        });
        return this;
    }

    public has(token: ServiceToken): boolean
    {
        if (typeof token === "string")
        {
            if (this.frameworkInstanceRegistry.hasTypeName(token))
            {
                return true;
            }

            return this.bindingRegistry.has(token);
        }

        if (this.frameworkInstanceRegistry.hasConstructor(token))
        {
            return true;
        }

        return this.bindingRegistry.has(token);
    }

    public async resolve<InstanceType>(
        token: ServiceToken<InstanceType>,
        requestScopedInstanceStore?: RequestScopedInstanceStore
    ): Promise<InstanceType>
    {
        return this.dependencyResolver.resolve(token, {
            requestScopedInstanceStore: requestScopedInstanceStore,
        });
    }

    public validateGraph(): void
    {
        const structuralGraphValidator = new StructuralGraphValidator({
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
        });

        structuralGraphValidator.validate();
    }

    public getClassMetadata(classKey: string): ClassMetadata | null
    {
        return this.dependencyMap.get(classKey) ?? null;
    }

    public findClassMetadataByConstructor(concreteConstructor: ServiceConstructor): ClassMetadata | null
    {
        const candidateKeys = this.classNameIndex.get(concreteConstructor.name);

        if (candidateKeys === undefined || candidateKeys.length !== 1)
        {
            return null;
        }

        const classKey = candidateKeys[0];

        if (classKey === undefined)
        {
            return null;
        }

        return this.dependencyMap.get(classKey) ?? null;
    }

    public createRequestScopedInstanceStore(): RequestScopedInstanceStore
    {
        return new RequestScopedInstanceStore();
    }

    public getInvocationParameterResolver(): InvocationParameterResolver
    {
        return this.invocationParameterResolver;
    }

    private assertTokenDoesNotCollideWithFrameworkInstance(token: ServiceToken): void
    {
        // Framework instances are resolved by type name before userland bindings in
        // `resolveStringToken`, so a userland string token matching a framework instance
        // name (e.g. binding 'Router', 'MiddlewareGlobalRegistry') would be silently
        // shadowed at resolution time. Fail fast at bind time instead so the conflict
        // is obvious at the exact `container.bind(...)` call that caused it.
        //
        // Constructor-token collisions (a userland class whose .name matches a framework
        // instance type name) are a separate, more nuanced case tracked by the
        // "Constructor Name Collision in DependencyResolver ClassKey Lookup" ticket
        // and are not covered by this guard.
        // VOLT-112
        if (typeof token !== "string")
        {
            return;
        }

        if (!this.frameworkInstanceRegistry.hasTypeName(token))
        {
            return;
        }

        throw new Error(
            `Cannot bind string token '${token}' — it collides with a framework-registered instance of the same name ` +
            `(e.g. 'Router', 'MiddlewareGlobalRegistry'). Framework instances are resolved first and would silently ` +
            `shadow your binding at resolution time. Rename your interface token to something unambiguous, ` +
            `or resolve the framework class directly via its constructor reference.`
        );
    }
}
