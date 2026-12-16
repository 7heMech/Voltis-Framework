import ts from "typescript";
import type { TypeReferenceNormaliser } from "#voltis/modules/Container/MapCompilation/TypeReferenceNormaliser";
import type { UnresolvedParameter } from "#voltis/modules/Container/MapCompilation/ConstructorParameterExtractor";

export class MethodParameterExtractor
{
    private readonly typeReferenceNormaliser: TypeReferenceNormaliser;

    public constructor(typeReferenceNormaliser: TypeReferenceNormaliser)
    {
        this.typeReferenceNormaliser = typeReferenceNormaliser;
    }

    public extract(classDeclaration: ts.ClassDeclaration): Map<string, UnresolvedParameter[]>
    {
        const methodParameterMap = new Map<string, UnresolvedParameter[]>();

        for (const member of classDeclaration.members)
        {
            if (!ts.isMethodDeclaration(member))
            {
                continue;
            }

            if (!this.isPublicInstanceMethod(member))
            {
                continue;
            }

            const methodName = this.extractMethodName(member);

            if (methodName === null)
            {
                continue;
            }

            methodParameterMap.set(methodName, this.mapParameters(member.parameters));
        }

        return methodParameterMap;
    }

    private isPublicInstanceMethod(methodDeclaration: ts.MethodDeclaration): boolean
    {
        // A method with no modifiers has no access keywords, meaning it is implicitly public
        // and an instance method — both conditions for DI invocation parameter extraction.
        if (methodDeclaration.modifiers === undefined)
        {
            return true;
        }

        for (const modifier of methodDeclaration.modifiers)
        {
            if (modifier.kind === ts.SyntaxKind.PrivateKeyword)
            {
                return false;
            }

            if (modifier.kind === ts.SyntaxKind.ProtectedKeyword)
            {
                return false;
            }

            if (modifier.kind === ts.SyntaxKind.StaticKeyword)
            {
                return false;
            }
        }

        return true;
    }

    private extractMethodName(methodDeclaration: ts.MethodDeclaration): string | null
    {
        if (ts.isIdentifier(methodDeclaration.name))
        {
            return methodDeclaration.name.text;
        }

        if (ts.isStringLiteral(methodDeclaration.name))
        {
            return methodDeclaration.name.text;
        }

        return null;
    }

    private mapParameters(parameters: ts.NodeArray<ts.ParameterDeclaration>): UnresolvedParameter[]
    {
        const mapped: UnresolvedParameter[] = [];

        for (const parameter of parameters)
        {
            if (!ts.isIdentifier(parameter.name))
            {
                mapped.push({
                    name: "<destructured>",
                    declaredTypeName: null,
                    isOptional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
                    isPrimitive: false,
                });
                continue;
            }

            const normalised = this.typeReferenceNormaliser.normalise(parameter.type);

            mapped.push({
                name: parameter.name.text,
                declaredTypeName: normalised?.baseTypeName ?? null,
                isOptional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
                isPrimitive: normalised?.isPrimitive ?? false,
            });
        }

        return mapped;
    }
}
