import type { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import type { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

type VisitState = "visiting" | "visited";

export type StructuralGraphValidatorOptions = {
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    readonly bindingRegistry: BindingRegistry;
    readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
};

export class StructuralGraphValidator
{
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;

    public constructor(options: StructuralGraphValidatorOptions)
    {
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.bindingRegistry = options.bindingRegistry;
        this.frameworkInstanceRegistry = options.frameworkInstanceRegistry;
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

        // Walk every binding — both string-token (e.g. container.bind('FooInterface', Foo))
        // and constructor-token (e.g. container.singleton(MyService, MyServiceImpl)) — and
        // treat each binding's implementation class as a validation root. Missing either
        // would silently skip unresolvable dependencies until runtime.
        for (const binding of this.bindingRegistry.allBindings())
        {
            const rootClassKey = this.findClassKeyForConstructorName(binding.implementation.name);

            if (rootClassKey !== null)
            {
                rootClassKeys.add(rootClassKey);
            }
        }

        return [...rootClassKeys];
    }

    private findClassKeyForConstructorName(constructorName: string): string | null
    {
        const candidates = this.classNameIndex.get(constructorName);

        if (candidates === undefined || candidates.length === 0)
        {
            return null;
        }

        if (candidates.length > 1)
        {
            return null;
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
            return;
        }

        if (parameterMetadata.declaredTypeName === null)
        {
            return;
        }

        if (this.frameworkInstanceRegistry.hasTypeName(parameterMetadata.declaredTypeName))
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
