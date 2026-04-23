import type { FileSymbolOrigin, ImportResolutionMap } from "@voltis/modules/Container/MapCompilation/ImportResolutionMapBuilder";

export class CanonicalTypeKeyResolver
{
    private static readonly maxReExportChainLength = 32;

    private readonly importResolutionMap: ImportResolutionMap;

    public constructor(importResolutionMap: ImportResolutionMap)
    {
        this.importResolutionMap = importResolutionMap;
    }

    public resolve(referencingFileRelativePath: string, declaredTypeName: string): string | null
    {
        const symbolOrigin = this.importResolutionMap.lookupSymbol(referencingFileRelativePath, declaredTypeName);

        if (symbolOrigin === null)
        {
            return null;
        }

        return this.resolveSymbolOrigin(symbolOrigin, 0);
    }

    public static buildLocalClassKey(declaringFileRelativePath: string, className: string): string
    {
        return `${declaringFileRelativePath}#${className}`;
    }

    private resolveSymbolOrigin(symbolOrigin: FileSymbolOrigin, chainLength: number): string | null
    {
        if (chainLength > CanonicalTypeKeyResolver.maxReExportChainLength)
        {
            return null;
        }

        if (symbolOrigin.kind === "local-class")
        {
            return CanonicalTypeKeyResolver.buildLocalClassKey(
                symbolOrigin.local.declaringFileRelativePath,
                symbolOrigin.local.originalClassName
            );
        }

        const nextSymbolOrigin = this.importResolutionMap.lookupSymbol(
            symbolOrigin.imported.targetFileRelativePath,
            symbolOrigin.imported.originalExportName
        );

        if (nextSymbolOrigin === null)
        {
            return null;
        }

        return this.resolveSymbolOrigin(nextSymbolOrigin, chainLength + 1);
    }
}
