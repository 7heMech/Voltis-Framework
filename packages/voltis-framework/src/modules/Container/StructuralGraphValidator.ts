import type { BindingRegistry } from "#voltis/modules/Container/BindingRegistry";
import { CaptiveDependencyError } from "#voltis/modules/Container/Errors/CaptiveDependencyError";
import { UnplaceableRootClassError } from "#voltis/modules/Container/Errors/UnplaceableRootClassError";
import type { FrameworkFactoryRegistrationBook } from "#voltis/modules/Container/FrameworkFactoryRegistrationBook";
import type { FrameworkInstanceRegistry } from "#voltis/modules/Container/FrameworkInstanceRegistry";
import type { Binding } from "#voltis/modules/Container/Types/Binding";
import { BindingKind } from "#voltis/modules/Container/Types/Binding";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
import type { ClassMetadata } from "#voltis/modules/Container/Types/ClassMetadata";
import type { CompiledClassRegistry } from "#voltis/modules/Container/Types/CompiledClassRegistry";
import type { DependencyMap } from "#voltis/modules/Container/Types/DependencyMap";
import type { DependencyPathStep } from "#voltis/modules/Container/Types/DependencyPathStep";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import type { ParameterMetadata } from "#voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

type VisitState = "visiting" | "visited";

/**
 * What one constructor parameter resolves to, as the lifetime pass sees
 * it: the step it adds to a dependency path and, when the container
 * builds it from a scanned class, that class's metadata, whose own
 * parameters the pass follows. `builtClassMetadata` is null when there
 * is no class to follow: a factory, a framework service, an unscanned
 * class.
 */
type ParameterDependency = {
    readonly step: DependencyPathStep;
    readonly builtClassMetadata: ClassMetadata | null;
};

/**
 * A dependency path from a singleton, which always starts at the
 * singleton itself.
 */
type PathFromSingleton = readonly [DependencyPathStep, ...DependencyPathStep[]];

export type StructuralGraphValidatorOptions = {
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    readonly bindingRegistry: BindingRegistry;
    readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    /** Framework factory services registered via `registerFramework*Factory`. Omitting this is
     * allowed for tests that construct the validator directly and do not exercise the factory path. */
    readonly frameworkFactoryRegistrationBook?: FrameworkFactoryRegistrationBook;
    /**
     * Optional pre-compiled class registry produced by `voltis build`. When
     * supplied, the validator walks bindings via constructor identity rather
     * than `.name` — required for boot-time validation to behave correctly
     * inside a minified bundle where multiple unrelated classes can share
     * the same `Function.prototype.name`.
     */
    readonly compiledClassRegistry?: CompiledClassRegistry;
    /**
     * Classes the container resolves at runtime though no binding names
     * them — the event listeners and subscribers the modules registered.
     * Each is a root of the walk, as a class binding's implementation
     * is, and must be placed: one the container cannot find among the
     * scanned classes, or whose file does not export it, fails the boot.
     */
    readonly additionalRootConstructors?: readonly ServiceConstructor[];
};

export class StructuralGraphValidator
{
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly frameworkFactoryRegistrationBook: FrameworkFactoryRegistrationBook | null;
    private readonly compiledClassRegistry: CompiledClassRegistry | null;
    private readonly additionalRootConstructors: readonly ServiceConstructor[];
    // Precomputed set of class keys whose construction is delegated to a user-supplied
    // factory. The validator treats these classes as opaque leaves in the graph walk:
    // their constructor parameters are the factory's responsibility, so we must not
    // demand reachability for them and must not recurse into their declared dependencies.
    private readonly factoryBoundClassKeys: ReadonlySet<string>;
    // Every binding registered on a constructor token, keyed by the class key
    // the token stands for: what the resolver consults when auto-injection
    // reaches a class by its key.
    private readonly constructorTokenBindingsByClassKey: ReadonlyMap<string, Binding>;

    public constructor(options: StructuralGraphValidatorOptions)
    {
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.bindingRegistry = options.bindingRegistry;
        this.frameworkInstanceRegistry = options.frameworkInstanceRegistry;
        this.frameworkFactoryRegistrationBook = options.frameworkFactoryRegistrationBook ?? null;
        this.compiledClassRegistry = options.compiledClassRegistry ?? null;
        this.additionalRootConstructors = options.additionalRootConstructors ?? [];
        this.factoryBoundClassKeys = this.collectFactoryBoundClassKeys();
        this.constructorTokenBindingsByClassKey = this.collectConstructorTokenBindingsByClassKey();
    }

    public validate(): void
    {
        const nodeVisitStates = new Map<string, VisitState>();

        for (const rootClassKey of this.collectReachableRootClassKeys())
        {
            this.visitNode(rootClassKey, nodeVisitStates, []);
        }

        this.refuseCaptiveDependencies();
    }

    private collectReachableRootClassKeys(): readonly string[]
    {
        const rootClassKeys = new Set<string>();

        // Walk every class binding — both string-token (e.g. container.bind('FooInterface', Foo))
        // and constructor-token (e.g. container.singleton(MyService, MyServiceImpl)) — and
        // treat each binding's implementation class as a validation root. Missing either
        // would silently skip unresolvable dependencies until runtime.
        //
        // Factory bindings are deliberately excluded: they produce instances through an
        // opaque user-supplied function, so there is no "implementation class" to walk
        // — the factory is responsible for providing a valid instance and its internal
        // construction steps are invisible to the dependency-graph walker.
        for (const binding of this.bindingRegistry.allBindings())
        {
            if (binding.kind === BindingKind.FACTORY)
            {
                continue;
            }

            const rootClassKey = this.findClassKeyForConstructor(binding.implementation);

            if (rootClassKey !== null)
            {
                rootClassKeys.add(rootClassKey);
            }
        }

        for (const rootConstructor of this.additionalRootConstructors)
        {
            rootClassKeys.add(this.requirePlacedRootClassKey(rootConstructor));
        }

        return [...rootClassKeys];
    }

    /**
     * The class key of a root no binding names. A binding's
     * implementation the scan never saw is left out of the walk; a root
     * like this must be placed, because the container resolves it at
     * runtime with nothing else to check it first.
     */
    private requirePlacedRootClassKey(rootConstructor: ServiceConstructor): string
    {
        const rootClassKey = this.findClassKeyForConstructor(rootConstructor);
        const rootMetadata = rootClassKey === null ? undefined : this.dependencyMap.get(rootClassKey);

        if (rootClassKey === null || rootMetadata === undefined)
        {
            throw new UnplaceableRootClassError(readConstructorName(rootConstructor), "not-found");
        }

        if (rootMetadata.exportKind === ClassExportKind.NONE)
        {
            throw new UnplaceableRootClassError(rootMetadata.className, "not-exported");
        }

        return rootClassKey;
    }

    private collectFactoryBoundClassKeys(): ReadonlySet<string>
    {
        const factoryBoundClassKeys = new Set<string>();

        for (const binding of this.bindingRegistry.allBindings())
        {
            if (binding.kind !== BindingKind.FACTORY)
            {
                continue;
            }

            // Only constructor-token factory bindings can be mapped to a class key —
            // string-token factories produce values addressed purely by name, and the
            // "treat as opaque leaf" check that matters for them is already handled by
            // skipping them in collectReachableRootClassKeys.
            if (typeof binding.token === "string")
            {
                continue;
            }

            const classKey = this.findClassKeyForConstructor(binding.token);

            if (classKey === null)
            {
                continue;
            }

            factoryBoundClassKeys.add(classKey);
        }

        return factoryBoundClassKeys;
    }

    private collectConstructorTokenBindingsByClassKey(): ReadonlyMap<string, Binding>
    {
        const bindingsByClassKey = new Map<string, Binding>();

        for (const binding of this.bindingRegistry.allBindings())
        {
            if (typeof binding.token === "string")
            {
                continue;
            }

            const tokenClassKey = this.findClassKeyForBindingToken(binding.token);

            if (tokenClassKey !== null)
            {
                bindingsByClassKey.set(tokenClassKey, binding);
            }
        }

        return bindingsByClassKey;
    }

    /**
     * The class key a binding's constructor token stands for: by
     * identity in a compiled build, by name otherwise. Unlike
     * `findClassKeyForConstructor`, a name several scanned classes
     * share maps to none of them rather than failing the boot — the
     * resolver matches a token by identity and never by name, so the
     * ambiguity is no fault in the app, and a capture this leaves
     * unplaced is still refused at resolution time.
     */
    private findClassKeyForBindingToken(token: ServiceConstructor): string | null
    {
        if (this.compiledClassRegistry !== null)
        {
            return this.compiledClassRegistry.byConstructor.get(token) ?? null;
        }

        const candidates = this.classNameIndex.get(token.name);

        if (candidates === undefined || candidates.length !== 1)
        {
            return null;
        }

        return candidates[0] ?? null;
    }

    /**
     * Resolve a constructor reference to its canonical class key.
     *
     * In a bundled production build (compiled class registry installed),
     * identity is the ONLY safe lookup: `Function.prototype.name` may have been
     * mangled by a minifier, so any classNameIndex hit could silently map to
     * the wrong class. A miss here is meaningful — it means the constructor
     * has no static export path the bundler could follow — and the validator
     * propagates that as a `null` so the calling site can distinguish "no
     * binding for this constructor" from "wrong binding silently chosen".
     *
     * Outside a bundle, the classNameIndex path remains the dev-time fallback
     * for `bun run main.ts`.
     */
    private findClassKeyForConstructor(concreteConstructor: ServiceConstructor): string | null
    {
        if (this.compiledClassRegistry !== null)
        {
            const identityClassKey = this.compiledClassRegistry.byConstructor.get(concreteConstructor);

            if (identityClassKey === undefined)
            {
                return null;
            }

            return identityClassKey;
        }

        const candidates = this.classNameIndex.get(concreteConstructor.name);

        if (candidates === undefined || candidates.length === 0)
        {
            return null;
        }

        if (candidates.length > 1)
        {
            // Mirrors DependencyResolver.findClassKeyForConstructor's throw: an
            // ambiguous name fails the boot here, rather than leaving the class out of
            // the walk, so the ambiguity surfaces when this pass runs and not at the
            // class's first resolution.
            throw new Error(
                `Ambiguous class name '${concreteConstructor.name}': multiple classes share this name in the scanned userland ` +
                `(${candidates.join(", ")}). Boot-time graph validation cannot tell which of them a binding or a registered ` +
                `listener means, because the class's .name maps to more than one class. Rename one of the colliding classes ` +
                `so their .name is unique.`
            );
        }

        return candidates[0] ?? null;
    }

    private visitNode(classKey: string, visitStates: Map<string, VisitState>, activeStack: string[]): void
    {
        const currentState = visitStates.get(classKey);

        if (currentState === "visited")
        {
            return;
        }

        if (currentState === "visiting")
        {
            const cyclePath = [...activeStack.slice(activeStack.indexOf(classKey)), classKey].join(" -> ");
            throw new Error(`Circular dependency detected in dependency graph: ${cyclePath}`);
        }

        // Classes whose construction is delegated to a factory are opaque leaves in the
        // graph walk. Their constructor parameters are the factory's concern — the
        // container never invokes their declared constructor, so requiring the declared
        // parameter types to be resolvable here would produce false-positive validation
        // errors for exactly the cases factory bindings were introduced to solve
        // (e.g. a class with required primitive config).
        if (this.factoryBoundClassKeys.has(classKey))
        {
            visitStates.set(classKey, "visited");
            return;
        }

        const classMetadata = this.dependencyMap.get(classKey);

        if (classMetadata === undefined)
        {
            return;
        }

        visitStates.set(classKey, "visiting");
        activeStack.push(classKey);

        for (const parameterMetadata of classMetadata.constructorParameters)
        {
            this.validateParameterReachability(parameterMetadata, classMetadata);

            if (parameterMetadata.dependencyKey !== null)
            {
                this.visitNode(parameterMetadata.dependencyKey, visitStates, activeStack);
            }
        }

        activeStack.pop();
        visitStates.set(classKey, "visited");
    }

    private validateParameterReachability(
        parameterMetadata: ParameterMetadata,
        owningClassMetadata: ClassMetadata
    ): void
    {
        if (parameterMetadata.isPrimitive)
        {
            // Required primitive constructor parameters (string, number, boolean, etc.)
            // cannot be auto-injected by the container — DependencyResolver.resolveParameter
            // produces `undefined` for every primitive, which silently injects an invalid
            // value into what the class expected to be a real string/number/etc. The only
            // correct way to construct such a class is via a factory binding that supplies
            // the primitives explicitly. Fail at boot if the user has not registered one.
            //
            // This check runs only for classes that reached the walk via a CLASS binding
            // — factory-bound classes are filtered out earlier in `visitNode` before any
            // parameter is inspected, so a factory binding on the owning class makes this
            // check unreachable for that class.
            if (parameterMetadata.isOptional)
            {
                return;
            }

            throw new Error(
                `Class '${owningClassMetadata.className}' (${owningClassMetadata.classKey}) has a required primitive constructor parameter ` +
                `'${parameterMetadata.name}: ${parameterMetadata.declaredTypeName}'. ` +
                `The container cannot auto-inject primitive values (strings, numbers, booleans, etc.). ` +
                `Register a factory binding for this class that supplies the primitive explicitly, e.g.:\n` +
                `    container.bindFactorySingleton('${owningClassMetadata.className}Token', (context) => new ${owningClassMetadata.className}(/* pass '${parameterMetadata.name}' here */));\n` +
                `Or make the parameter optional if its absence is valid at runtime.`
            );
        }

        if (parameterMetadata.declaredTypeName === null)
        {
            // Parameters with no declared type name (e.g. destructured constructor params
            // that never resolve to a single type identifier) can only be resolved by the
            // runtime if they're optional — DependencyResolver.resolveParameter throws the
            // equivalent error otherwise. Mirror that logic here so the boot-time
            // validation actually catches the failure with a clear, actionable message
            // instead of silently deferring it to first-resolution.
            if (parameterMetadata.isOptional)
            {
                return;
            }

            throw new Error(
                `Class '${owningClassMetadata.className}' (${owningClassMetadata.classKey}) has a required constructor parameter ` +
                `'${parameterMetadata.name}' with no declared type annotation (e.g. a destructured parameter). ` +
                `The container cannot auto-inject parameters without a declared type. ` +
                `Either make the parameter optional, give it an explicit typed form, or refactor the class so its dependencies are declared as individually-typed constructor parameters.`
            );
        }

        if (this.frameworkInstanceRegistry.hasTypeName(parameterMetadata.declaredTypeName))
        {
            return;
        }

        if (this.frameworkFactoryRegistrationBook?.hasTypeName(parameterMetadata.declaredTypeName) === true)
        {
            return;
        }

        if (this.bindingRegistry.has(parameterMetadata.declaredTypeName))
        {
            return;
        }

        if (parameterMetadata.dependencyKey !== null && this.dependencyMap.has(parameterMetadata.dependencyKey))
        {
            return;
        }

        if (parameterMetadata.isOptional)
        {
            return;
        }

        throw new Error(
            `Class '${owningClassMetadata.className}' (${owningClassMetadata.classKey}) has an unresolvable constructor parameter ` +
            `'${parameterMetadata.name}: ${parameterMetadata.declaredTypeName}'. ` +
            `No framework instance, interface binding, or in-scope class matches this type. ` +
            `Bind '${parameterMetadata.declaredTypeName}' in a module's register() method if it is an interface.`
        );
    }

    /**
     * The lifetime pass. A singleton is built once and kept for the life
     * of the application, and a transient it takes is built with it and
     * kept as long, so a request-scoped registration anywhere on that
     * chain would be captured and shared with every later request. Each
     * singleton class binding is walked with visit state of its own: the
     * structural walk marks a class visited the first time any binding
     * reaches it, so a class first reached from a transient binding
     * would never be walked again from a singleton.
     *
     * The walk follows only what the container builds from scanned
     * classes. A factory-built singleton, or a factory a singleton
     * takes, is opaque here; the resolution path refuses the capture
     * when the factory resolves the service.
     */
    private refuseCaptiveDependencies(): void
    {
        for (const binding of this.bindingRegistry.allBindings())
        {
            if (binding.kind !== BindingKind.CLASS || binding.lifetime !== Lifetime.SINGLETON)
            {
                continue;
            }

            const singletonClassKey = this.findClassKeyForConstructor(binding.implementation);
            const singletonMetadata = singletonClassKey === null ? undefined : this.dependencyMap.get(singletonClassKey);

            if (singletonMetadata === undefined)
            {
                continue;
            }

            this.refuseRequestScopedDependencies(
                singletonMetadata,
                [{ label: singletonMetadata.className, lifetime: Lifetime.SINGLETON }],
                new Set()
            );
        }
    }

    /**
     * Walk the constructor parameters of a class the singleton holds,
     * depth-first through transients, and fail on the first
     * request-scoped registration. Another singleton ends the walk: a
     * class-bound one is checked on its own walk, where the path names
     * it as the holder, and a factory-built one at resolution time.
     */
    private refuseRequestScopedDependencies(
        classMetadata: ClassMetadata,
        pathFromSingleton: PathFromSingleton,
        walkedClassKeys: Set<string>
    ): void
    {
        walkedClassKeys.add(classMetadata.classKey);

        for (const parameterMetadata of classMetadata.constructorParameters)
        {
            const dependency = this.findParameterDependency(parameterMetadata);

            if (dependency === null)
            {
                continue;
            }

            const pathToDependency: PathFromSingleton = [...pathFromSingleton, dependency.step];

            if (dependency.step.lifetime === Lifetime.REQUEST_SCOPED)
            {
                throw new CaptiveDependencyError({
                    singletonLabel: pathFromSingleton[0].label,
                    requestScopedLabel: dependency.step.label,
                    dependencyPath: pathToDependency,
                });
            }

            const builtClassMetadata = dependency.builtClassMetadata;

            if (
                dependency.step.lifetime !== Lifetime.TRANSIENT ||
                builtClassMetadata === null ||
                walkedClassKeys.has(builtClassMetadata.classKey)
            )
            {
                continue;
            }

            this.refuseRequestScopedDependencies(builtClassMetadata, pathToDependency, walkedClassKeys);
        }
    }

    /**
     * What the resolver builds for one constructor parameter, checked
     * in the order it dispatches: a framework instance, a framework
     * factory, a binding on the declared type name, then the declared
     * class — through a binding on its constructor when it has one.
     * Null when the parameter resolves to nothing the container builds.
     */
    private findParameterDependency(parameterMetadata: ParameterMetadata): ParameterDependency | null
    {
        const declaredTypeName = parameterMetadata.declaredTypeName;

        if (parameterMetadata.isPrimitive || declaredTypeName === null)
        {
            return null;
        }

        if (this.frameworkInstanceRegistry.hasTypeName(declaredTypeName))
        {
            return {
                step: { label: declaredTypeName, lifetime: Lifetime.SINGLETON },
                builtClassMetadata: null,
            };
        }

        const frameworkFactoryEntry = this.frameworkFactoryRegistrationBook?.findByTypeName(declaredTypeName);

        if (frameworkFactoryEntry !== undefined)
        {
            return {
                step: { label: declaredTypeName, lifetime: frameworkFactoryEntry.lifetime },
                builtClassMetadata: null,
            };
        }

        const typeNameBinding = this.bindingRegistry.findByToken(declaredTypeName);

        if (typeNameBinding !== null)
        {
            return this.describeBindingDependency(typeNameBinding, declaredTypeName);
        }

        const declaredClassMetadata = parameterMetadata.dependencyKey === null
            ? undefined
            : this.dependencyMap.get(parameterMetadata.dependencyKey);

        if (declaredClassMetadata === undefined)
        {
            return null;
        }

        const constructorTokenBinding = this.constructorTokenBindingsByClassKey.get(declaredClassMetadata.classKey);

        if (constructorTokenBinding !== undefined)
        {
            return this.describeBindingDependency(constructorTokenBinding, declaredClassMetadata.className);
        }

        return {
            step: { label: declaredClassMetadata.className, lifetime: Lifetime.TRANSIENT },
            builtClassMetadata: declaredClassMetadata,
        };
    }

    private describeBindingDependency(binding: Binding, tokenLabel: string): ParameterDependency
    {
        if (binding.kind === BindingKind.FACTORY)
        {
            return {
                step: { label: tokenLabel, lifetime: binding.lifetime },
                builtClassMetadata: null,
            };
        }

        const implementationClassKey = this.findClassKeyForConstructor(binding.implementation);
        const implementationMetadata = implementationClassKey === null
            ? null
            : (this.dependencyMap.get(implementationClassKey) ?? null);

        return {
            step: { label: implementationMetadata?.className ?? tokenLabel, lifetime: binding.lifetime },
            builtClassMetadata: implementationMetadata,
        };
    }
}
