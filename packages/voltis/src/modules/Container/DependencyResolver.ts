import { resolve as resolvePath } from "node:path";
import type { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";
import type { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { SingletonInstanceStore } from "@voltis/modules/Container/Lifetime/SingletonInstanceStore";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";

export type DependencyResolverOptions = {
    readonly basePath: string;
    readonly bindingRegistry: BindingRegistry;
    readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    readonly singletonInstanceStore: SingletonInstanceStore;
};

export type ResolveOptions = {
    readonly requestScopedInstanceStore?: RequestScopedInstanceStore | undefined;
};

export class DependencyResolver
{
    private readonly basePath: string;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly singletonInstanceStore: SingletonInstanceStore;
    private readonly loadedConstructorsByClassKey: Map<string, ServiceConstructor>;
    private readonly inFlightSingletonResolutions: Map<string, Promise<unknown>>;

    public constructor(options: DependencyResolverOptions)
    {
        this.basePath = options.basePath;
        this.bindingRegistry = options.bindingRegistry;
        this.frameworkInstanceRegistry = options.frameworkInstanceRegistry;
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.singletonInstanceStore = options.singletonInstanceStore;
        this.loadedConstructorsByClassKey = new Map();
        this.inFlightSingletonResolutions = new Map();
    }

    public async resolve<InstanceType>(
        token: ServiceToken<InstanceType>,
        resolveOptions: ResolveOptions = {}
    ): Promise<InstanceType>
    {
        const circularDependencyDetector = new CircularDependencyDetector();
        const instance = await this.resolveToken(token, resolveOptions, circularDependencyDetector);
        return instance as InstanceType;
    }

    private async resolveToken(
        token: ServiceToken,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        if (typeof token === "string")
        {
            return this.resolveStringToken(token, resolveOptions, circularDependencyDetector);
        }

        return this.resolveConstructorToken(token, resolveOptions, circularDependencyDetector);
    }

    private async resolveStringToken(
        stringToken: string,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        const frameworkInstance = this.frameworkInstanceRegistry.findByTypeName(stringToken);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        const binding = this.bindingRegistry.findByToken(stringToken);

        if (binding === null)
        {
            throw new Error(
                `No binding registered for string token '${stringToken}'. ` +
                `Register it with container.bind('${stringToken}', YourImplementation) in a module's register() method.`
            );
        }

        return this.instantiateConcreteClass(
            binding.implementation,
            binding.lifetime,
            resolveOptions,
            circularDependencyDetector
        );
    }

    private async resolveConstructorToken(
        constructorToken: ServiceConstructor,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        const frameworkInstance = this.frameworkInstanceRegistry.findByConstructor(constructorToken);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        const binding = this.bindingRegistry.findByToken(constructorToken);

        if (binding !== null)
        {
            return this.instantiateConcreteClass(
                binding.implementation,
                binding.lifetime,
                resolveOptions,
                circularDependencyDetector
            );
        }

        return this.instantiateConcreteClass(
            constructorToken,
            Lifetime.TRANSIENT,
            resolveOptions,
            circularDependencyDetector
        );
    }

    private async instantiateConcreteClass(
        concreteConstructor: ServiceConstructor,
        lifetime: Lifetime,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        const classKey = this.findClassKeyForConstructor(concreteConstructor);
        const resolutionKey = classKey ?? `constructor:${concreteConstructor.name}`;

        const cachedInstance = this.findCachedInstance(lifetime, resolutionKey, resolveOptions);

        if (cachedInstance !== undefined)
        {
            return cachedInstance;
        }

        // Singleton race protection: coalesce concurrent resolutions of the same singleton
        // onto a single in-flight Promise. Without this, two concurrent resolutions could
        // both pass the cache-miss check above, construct distinct instances, and the
        // second `storeCachedInstance` would silently overwrite the first — violating the
        // singleton guarantee. Creating and storing the Promise is synchronous (no await
        // in between), so concurrent callers always see an existing in-flight entry.
        if (lifetime === Lifetime.SINGLETON)
        {
            const existingResolution = this.inFlightSingletonResolutions.get(resolutionKey);

            if (existingResolution !== undefined)
            {
                return existingResolution;
            }

            const resolutionPromise = this.performInstantiation(
                concreteConstructor,
                classKey,
                lifetime,
                resolutionKey,
                resolveOptions,
                circularDependencyDetector
            );

            this.inFlightSingletonResolutions.set(resolutionKey, resolutionPromise);

            try
            {
                return await resolutionPromise;
            }
            finally
            {
                this.inFlightSingletonResolutions.delete(resolutionKey);
            }
        }

        return this.performInstantiation(
            concreteConstructor,
            classKey,
            lifetime,
            resolutionKey,
            resolveOptions,
            circularDependencyDetector
        );
    }

    private async performInstantiation(
        concreteConstructor: ServiceConstructor,
        classKey: string | null,
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        circularDependencyDetector.enter(resolutionKey);

        try
        {
            const classMetadata = classKey === null ? null : (this.dependencyMap.get(classKey) ?? null);
            const constructorArguments = classMetadata === null
                ? []
                : await this.resolveConstructorArguments(classMetadata, resolveOptions, circularDependencyDetector);

            const instance = new concreteConstructor(...constructorArguments);

            this.storeCachedInstance(lifetime, resolutionKey, instance, resolveOptions);

            return instance;
        }
        finally
        {
            circularDependencyDetector.exit(resolutionKey);
        }
    }

    private async resolveConstructorArguments(
        classMetadata: ClassMetadata,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown[]>
    {
        const resolvedArguments: unknown[] = [];

        for (const parameterMetadata of classMetadata.constructorParameters)
        {
            resolvedArguments.push(
                await this.resolveParameter(
                    parameterMetadata,
                    classMetadata,
                    resolveOptions,
                    circularDependencyDetector
                )
            );
        }

        return resolvedArguments;
    }

    /**
     * Public entry point for resolving a single parameter value during a method invocation
     * (e.g. controller action arguments). Creates a fresh cycle detector internally since each
     * top-level invocation parameter is an independent resolution subtree — any genuine cycle
     * will be caught inside the parameter's own subtree via `resolveConstructorArguments`.
     *
     * This is the method callers outside the container (e.g. `InvocationParameterResolver`)
     * should use. The internal `resolveParameter` helper is kept private so external callers
     * cannot pass in mismatched `CircularDependencyDetector` instances.
     */
    public async resolveInvocationParameter(
        parameterMetadata: ParameterMetadata,
        owningClassMetadata: ClassMetadata,
        resolveOptions: ResolveOptions
    ): Promise<unknown>
    {
        const circularDependencyDetector = new CircularDependencyDetector();
        return this.resolveParameter(
            parameterMetadata,
            owningClassMetadata,
            resolveOptions,
            circularDependencyDetector
        );
    }

    private async resolveParameter(
        parameterMetadata: ParameterMetadata,
        owningClassMetadata: ClassMetadata,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        if (parameterMetadata.isPrimitive)
        {
            return undefined;
        }

        if (parameterMetadata.declaredTypeName === null)
        {
            if (parameterMetadata.isOptional)
            {
                return undefined;
            }

            throw new Error(
                `Cannot resolve parameter '${parameterMetadata.name}' of '${owningClassMetadata.className}': no type annotation.`
            );
        }

        const frameworkInstance = this.frameworkInstanceRegistry.findByTypeName(parameterMetadata.declaredTypeName);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        if (this.bindingRegistry.has(parameterMetadata.declaredTypeName))
        {
            return this.resolveStringToken(
                parameterMetadata.declaredTypeName,
                resolveOptions,
                circularDependencyDetector
            );
        }

        if (parameterMetadata.dependencyKey !== null)
        {
            return this.resolveByClassKey(
                parameterMetadata.dependencyKey,
                resolveOptions,
                circularDependencyDetector
            );
        }

        if (parameterMetadata.isOptional)
        {
            return undefined;
        }

        throw new Error(
            `Cannot resolve parameter '${parameterMetadata.name}: ${parameterMetadata.declaredTypeName}' of '${owningClassMetadata.className}'. ` +
            `No framework instance, binding or known class metadata matches this parameter. ` +
            `Consider explicitly binding '${parameterMetadata.declaredTypeName}' in a module's register() method.`
        );
    }

    private async resolveByClassKey(
        classKey: string,
        resolveOptions: ResolveOptions,
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        const classMetadata = this.dependencyMap.get(classKey);

        if (classMetadata === undefined)
        {
            throw new Error(
                `No class metadata found for canonical key '${classKey}'. ` +
                `This should never happen after structural validation — it indicates a compiler bug.`
            );
        }

        const concreteConstructor = await this.loadConstructorForClassKey(classKey, classMetadata);

        // Honour any explicit constructor-token binding (e.g. container.singleton(MyService, MyService))
        // so its configured implementation and lifetime are respected during auto-injection,
        // not silently downgraded to a transient instance of the original class.
        const constructorBinding = this.bindingRegistry.findByToken(concreteConstructor);

        if (constructorBinding !== null)
        {
            return this.instantiateConcreteClass(
                constructorBinding.implementation,
                constructorBinding.lifetime,
                resolveOptions,
                circularDependencyDetector
            );
        }

        return this.instantiateConcreteClass(
            concreteConstructor,
            Lifetime.TRANSIENT,
            resolveOptions,
            circularDependencyDetector
        );
    }

    private async loadConstructorForClassKey(
        classKey: string,
        classMetadata: ClassMetadata
    ): Promise<ServiceConstructor>
    {
        const cachedConstructor = this.loadedConstructorsByClassKey.get(classKey);

        if (cachedConstructor !== undefined)
        {
            return cachedConstructor;
        }

        const absoluteModulePath = resolvePath(this.basePath, classMetadata.filePath);
        const importedModule: Record<string, unknown> = await import(absoluteModulePath);
        const exportedValue = importedModule[classMetadata.className];

        if (typeof exportedValue !== "function")
        {
            throw new Error(
                `Expected a class export '${classMetadata.className}' in file '${classMetadata.filePath}' but found none. ` +
                `Ensure the class is exported from its source file.`
            );
        }

        const concreteConstructor = exportedValue as ServiceConstructor;
        this.loadedConstructorsByClassKey.set(classKey, concreteConstructor);

        return concreteConstructor;
    }

    private findClassKeyForConstructor(concreteConstructor: ServiceConstructor): string | null
    {
        const candidateClassKeys = this.classNameIndex.get(concreteConstructor.name);

        if (candidateClassKeys === undefined || candidateClassKeys.length === 0)
        {
            return null;
        }

        if (candidateClassKeys.length > 1)
        {
            throw new Error(
                `Ambiguous class name '${concreteConstructor.name}': multiple classes share this name in the scanned userland (${candidateClassKeys.join(", ")}). ` +
                `Use an explicit binding to resolve this ambiguity.`
            );
        }

        return candidateClassKeys[0] ?? null;
    }

    private findCachedInstance(
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions
    ): unknown
    {
        if (lifetime === Lifetime.SINGLETON)
        {
            return this.singletonInstanceStore.get(resolutionKey);
        }

        if (lifetime === Lifetime.REQUEST_SCOPED)
        {
            return resolveOptions.requestScopedInstanceStore?.get(resolutionKey);
        }

        return undefined;
    }

    private storeCachedInstance(
        lifetime: Lifetime,
        resolutionKey: string,
        instance: unknown,
        resolveOptions: ResolveOptions
    ): void
    {
        if (lifetime === Lifetime.SINGLETON)
        {
            this.singletonInstanceStore.set(resolutionKey, instance);
            return;
        }

        if (lifetime === Lifetime.REQUEST_SCOPED)
        {
            resolveOptions.requestScopedInstanceStore?.set(resolutionKey, instance);
        }
    }
}
