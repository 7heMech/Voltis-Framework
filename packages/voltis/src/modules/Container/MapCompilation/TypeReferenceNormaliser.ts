import ts from "typescript";

export type NormalisedTypeReference = {
    readonly baseTypeName: string;
    readonly isPrimitive: boolean;
};

const primitiveTypeNames: ReadonlySet<string> = new Set([
    "string",
    "number",
    "boolean",
    "bigint",
    "symbol",
    "undefined",
    "null",
    "void",
    "any",
    "unknown",
    "never",
    "object",
]);

export class TypeReferenceNormaliser
{
    public normalise(typeNode: ts.TypeNode | undefined): NormalisedTypeReference | null
    {
        if (typeNode === undefined)
        {
            return null;
        }

        if (this.isUnsupportedTypeShape(typeNode))
        {
            return null;
        }

        const baseTypeName = this.extractBaseTypeName(typeNode);

        if (baseTypeName === null)
        {
            return null;
        }

        return {
            baseTypeName: baseTypeName,
            isPrimitive: primitiveTypeNames.has(baseTypeName),
        };
    }

    private isUnsupportedTypeShape(typeNode: ts.TypeNode): boolean
    {
        if (ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode))
        {
            return true;
        }

        if (ts.isArrayTypeNode(typeNode) || ts.isTupleTypeNode(typeNode))
        {
            return true;
        }

        if (ts.isLiteralTypeNode(typeNode))
        {
            return true;
        }

        if (ts.isFunctionTypeNode(typeNode) || ts.isConstructorTypeNode(typeNode))
        {
            return true;
        }

        if (ts.isTypeLiteralNode(typeNode))
        {
            return true;
        }

        return false;
    }

    private extractBaseTypeName(typeNode: ts.TypeNode): string | null
    {
        if (typeNode.kind === ts.SyntaxKind.StringKeyword)
        {
            return "string";
        }

        if (typeNode.kind === ts.SyntaxKind.NumberKeyword)
        {
            return "number";
        }

        if (typeNode.kind === ts.SyntaxKind.BooleanKeyword)
        {
            return "boolean";
        }

        if (typeNode.kind === ts.SyntaxKind.BigIntKeyword)
        {
            return "bigint";
        }

        if (typeNode.kind === ts.SyntaxKind.SymbolKeyword)
        {
            return "symbol";
        }

        if (typeNode.kind === ts.SyntaxKind.UndefinedKeyword)
        {
            return "undefined";
        }

        if (typeNode.kind === ts.SyntaxKind.VoidKeyword)
        {
            return "void";
        }

        if (typeNode.kind === ts.SyntaxKind.AnyKeyword)
        {
            return "any";
        }

        if (typeNode.kind === ts.SyntaxKind.UnknownKeyword)
        {
            return "unknown";
        }

        if (typeNode.kind === ts.SyntaxKind.NeverKeyword)
        {
            return "never";
        }

        if (typeNode.kind === ts.SyntaxKind.ObjectKeyword)
        {
            return "object";
        }

        if (ts.isTypeReferenceNode(typeNode))
        {
            return this.extractLeftmostIdentifier(typeNode.typeName);
        }

        return null;
    }

    private extractLeftmostIdentifier(entityName: ts.EntityName): string | null
    {
        if (ts.isIdentifier(entityName))
        {
            return entityName.text;
        }

        // Qualified name like `Foo.Bar` - take the leftmost root identifier
        return this.extractLeftmostIdentifier(entityName.left);
    }
}
