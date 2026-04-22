import ts from "typescript";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type {
    NormalisedTypeReference,
    TypeReferenceNormaliser
} from "@voltis/modules/Container/MapCompilation/TypeReferenceNormaliser";

export type UnresolvedParameter = {
    readonly name: string;
    readonly declaredTypeName: string | null;
    readonly isOptional: boolean;
    readonly isPrimitive: boolean;
};

export class ConstructorParameterExtractor
{
    private readonly typeReferenceNormaliser: TypeReferenceNormaliser;

    public constructor(typeReferenceNormaliser: TypeReferenceNormaliser)
    {
        this.typeReferenceNormaliser = typeReferenceNormaliser;
    }

    public extract(classDeclaration: ts.ClassDeclaration): UnresolvedParameter[]
    {
        const constructorDeclaration = this.findConstructorDeclaration(classDeclaration);

        if (constructorDeclaration === null)
        {
            return [];
        }

        return this.mapParameters(constructorDeclaration.parameters);
    }

    private findConstructorDeclaration(classDeclaration: ts.ClassDeclaration): ts.ConstructorDeclaration | null
    {
        for (const member of classDeclaration.members)
        {
            if (ts.isConstructorDeclaration(member))
            {
                return member;
            }
        }

        return null;
    }

    private mapParameters(parameters: ts.NodeArray<ts.ParameterDeclaration>): UnresolvedParameter[]
    {
        const mappedParameters: UnresolvedParameter[] = [];

        for (const parameter of parameters)
        {
            if (!ts.isIdentifier(parameter.name))
            {
                mappedParameters.push({
                    name: "<destructured>",
                    declaredTypeName: null,
                    isOptional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
                    isPrimitive: false,
                });
                continue;
            }

            const normalisedTypeReference: NormalisedTypeReference |
                null = this.typeReferenceNormaliser.normalise(parameter.type);

            mappedParameters.push({
                name: parameter.name.text,
                declaredTypeName: normalisedTypeReference?.baseTypeName ?? null,
                isOptional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
                isPrimitive: normalisedTypeReference?.isPrimitive ?? false,
            });
        }

        return mappedParameters;
    }

    public toParameterMetadata(
        unresolvedParameters: readonly UnresolvedParameter[],
        dependencyKeyResolver: (declaredTypeName: string | null) => string | null
    ): ParameterMetadata[]
    {
        const resolved: ParameterMetadata[] = [];

        for (const unresolvedParameter of unresolvedParameters)
        {
            resolved.push({
                name: unresolvedParameter.name,
                declaredTypeName: unresolvedParameter.declaredTypeName,
                dependencyKey: dependencyKeyResolver(unresolvedParameter.declaredTypeName),
                isOptional: unresolvedParameter.isOptional,
                isPrimitive: unresolvedParameter.isPrimitive,
            });
        }

        return resolved;
    }
}
