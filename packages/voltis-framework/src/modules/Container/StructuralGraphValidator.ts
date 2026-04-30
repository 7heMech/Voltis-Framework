import type { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import type { FrameworkFactoryRegistrationBook } from "@voltis/modules/Container/FrameworkFactoryRegistrationBook";
import type { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

type VisitState = "visiting" | "visited";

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
};

export class StructuralGraphValidator
{
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly frameworkFactoryRegistrationBook: FrameworkFactoryRegistrationBook | null;
    private readonly compiledClassRegistry: CompiledClassRegistry | null;
    // Precomputed set of class keys whose construction is delegated to a user-supplied
    // factory. The validator treats these classes as opaque leaves in the graph walk:
    // their constructor parameters are the factory's responsibility, so we must not
    // demand reachability for them and must not recurse into their declared dependencies.
    private readonly factoryBoundClassKeys: ReadonlySet<string>;

    public constructor(options: StructuralGraphValidatorOptions)
    {
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.bindingRegistry = options.bindingRegistry;
        this.frameworkInstanceRegistry = options.frameworkInstanceRegistry;
        this.frameworkFactoryRegistrationBook = options.frameworkFactoryRegistrationBook ?? null;
        this.compiledClassRegistry = options.compiledClassRegistry ?? null;
        this.factoryBoundClassKeys = this.collectFactoryBoundClassKeys();
    }

    public validate(): void
    {
        const nodeVisitStates = new Map<string, VisitState>();

        for (const rootClassKey of this.collectReachableRootClassKeys())
        {
            this.visitNode(rootClassKey, nodeVisitStates, []);
        }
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

        return [...rootClassKeys];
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
            // Mirror DependencyResolver.findClassKeyForConstructor's throw behaviour here.
            // Previously this silently returned null, which caused the ambiguously-named
            // class to be skipped from boot-time validation entirely — the user would get
            // no signal at startup and would only discover the problem on first resolution
            // via the resolver's runtime throw, defeating the purpose of the early
            // validation pass. Fail loudly at boot instead so the ambiguity is visible at
            // the exact point in time the boot-time validator is designed to catch it.
            throw new Error(
                `Ambiguous class name '${concreteConstructor.name}': multiple classes share this name in the scanned userland ` +
                `(${candidates.join(", ")}). Boot-time graph validation cannot determine which class the binding targets ` +
                `because the constructor token's .name maps to more than one class. Rename one of the colliding classes ` +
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
}
