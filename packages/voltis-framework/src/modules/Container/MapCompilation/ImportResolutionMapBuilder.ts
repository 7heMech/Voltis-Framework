import ts from "typescript";
import type { ImportSpecifierResolver } from "#voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import type { ParsedSourceFile } from "#voltis/modules/Container/MapCompilation/SourceFileParser";

export type ImportedSymbolOrigin = {
    readonly targetFileRelativePath: string;
    readonly originalExportName: string;
};

export type LocalClassOrigin = {
    readonly declaringFileRelativePath: string;
    readonly originalClassName: string;
};

export type FileSymbolOrigin =
    | {
        readonly kind: "imported";
        readonly imported: ImportedSymbolOrigin;
    }
    | {
        readonly kind: "local-class";
        readonly local: LocalClassOrigin;
    }
    | {
        readonly kind: "re-exported";
        readonly imported: ImportedSymbolOrigin;
    };

export type FileSymbolMap = ReadonlyMap<string, FileSymbolOrigin>;

export class ImportResolutionMap
{
    private readonly perFileSymbolMaps: Map<string, Map<string, FileSymbolOrigin>>;

    public constructor()
    {
        this.perFileSymbolMaps = new Map();
    }

    public recordSymbol(fileRelativePath: string, localName: string, symbolOrigin: FileSymbolOrigin): void
    {
        let fileSymbolMap = this.perFileSymbolMaps.get(fileRelativePath);

        if (fileSymbolMap === undefined)
        {
            fileSymbolMap = new Map();
            this.perFileSymbolMaps.set(fileRelativePath, fileSymbolMap);
        }

        fileSymbolMap.set(localName, symbolOrigin);
    }

    public lookupSymbol(fileRelativePath: string, localName: string): FileSymbolOrigin | null
    {
        const fileSymbolMap = this.perFileSymbolMaps.get(fileRelativePath);

        if (fileSymbolMap === undefined)
        {
            return null;
        }

        return fileSymbolMap.get(localName) ?? null;
    }

    public allFilePaths(): readonly string[]
    {
        return [...this.perFileSymbolMaps.keys()];
    }
}

export class ImportResolutionMapBuilder
{
    private readonly importSpecifierResolver: ImportSpecifierResolver;

    public constructor(importSpecifierResolver: ImportSpecifierResolver)
    {
        this.importSpecifierResolver = importSpecifierResolver;
    }

    public build(parsedSourceFiles: readonly ParsedSourceFile[]): ImportResolutionMap
    {
        const importResolutionMap = new ImportResolutionMap();

        for (const parsedSourceFile of parsedSourceFiles)
        {
            this.collectFileSymbols(importResolutionMap, parsedSourceFile);
        }

        return importResolutionMap;
    }

    private collectFileSymbols(importResolutionMap: ImportResolutionMap, parsedSourceFile: ParsedSourceFile): void
    {
        const fileRelativePath = parsedSourceFile.relativePath;

        for (const statement of parsedSourceFile.sourceFile.statements)
        {
            if (ts.isImportDeclaration(statement))
            {
                this.collectImportDeclaration(importResolutionMap, fileRelativePath, statement);
                continue;
            }

            if (ts.isClassDeclaration(statement) && statement.name !== undefined)
            {
                importResolutionMap.recordSymbol(fileRelativePath, statement.name.text, {
                    kind: "local-class",
                    local: {
                        declaringFileRelativePath: fileRelativePath,
                        originalClassName: statement.name.text,
                    },
                });
                continue;
            }

            if (ts.isExportDeclaration(statement))
            {
                this.collectExportDeclaration(importResolutionMap, fileRelativePath, statement);
                continue;
            }
        }
    }

    private collectImportDeclaration(
        importResolutionMap: ImportResolutionMap,
        importingFileRelativePath: string,
        importDeclaration: ts.ImportDeclaration
    ): void
    {
        if (importDeclaration.importClause === undefined)
        {
            return;
        }

        const moduleSpecifierNode = importDeclaration.moduleSpecifier;

        // The module specifier is almost always a string literal (e.g. './foo', '@modules/bar'),
        // but the TypeScript AST allows for dynamic expressions like import(someVariable).
        // Those cannot be statically resolved to a file path, so we skip them.
        // VOLT-116
        if (!ts.isStringLiteral(moduleSpecifierNode))
        {
            return;
        }

        const importSpecifier = moduleSpecifierNode.text;
        const resolvedTarget = this.importSpecifierResolver.resolve(importingFileRelativePath, importSpecifier);

        // Only trace imports that resolve to in-scope userland files (modules/ or shared/).
        // Out-of-scope imports (node_modules, voltis/* packages, config files, etc.) have no
        // class metadata in the dependency map, so there is nothing to trace or record for them.
        if (resolvedTarget.kind !== "in-scope")
        {
            return;
        }

        const targetFileRelativePath = resolvedTarget.targetRelativePath;
        const importClause = importDeclaration.importClause;

        if (importClause.name !== undefined)
        {
            importResolutionMap.recordSymbol(importingFileRelativePath, importClause.name.text, {
                kind: "imported",
                imported: {
                    targetFileRelativePath: targetFileRelativePath,
                    originalExportName: "default",
                },
            });
        }

        // If there are no named bindings (e.g. import-only for side effects, or default-only import),
        // there are no named symbols to record.
        if (importClause.namedBindings === undefined)
        {
            return;
        }

        // Namespace imports (import * as Foo from '...') collect everything under one alias.
        // We cannot map individual class names to their origins from this shape, so skip them.
        if (ts.isNamespaceImport(importClause.namedBindings))
        {
            return;
        }

        for (const importSpecifier of importClause.namedBindings.elements)
        {
            const originalExportName = importSpecifier.propertyName?.text ?? importSpecifier.name.text;

            importResolutionMap.recordSymbol(importingFileRelativePath, importSpecifier.name.text, {
                kind: "imported",
                imported: {
                    targetFileRelativePath: targetFileRelativePath,
                    originalExportName: originalExportName,
                },
            });
        }
    }

    private collectExportDeclaration(
        importResolutionMap: ImportResolutionMap,
        exportingFileRelativePath: string,
        exportDeclaration: ts.ExportDeclaration
    ): void
    {
        // Only handle re-exports that come from another module (e.g. export { Foo } from './foo').
        // Export declarations without a module specifier are local re-exports of already-declared
        // symbols in this file (e.g. export { localVar }), which are not relevant here.
        if (exportDeclaration.moduleSpecifier === undefined)
        {
            return;
        }

        // The module specifier must be a plain string literal to be statically resolvable.
        // Dynamic or computed specifiers cannot be traced to a file at analysis time.
        if (!ts.isStringLiteral(exportDeclaration.moduleSpecifier))
        {
            return;
        }

        const resolvedTarget = this.importSpecifierResolver.resolve(
            exportingFileRelativePath,
            exportDeclaration.moduleSpecifier.text
        );

        // Skip re-exports of out-of-scope modules (node_modules, voltis/* packages, etc.)
        // as those have no class metadata and do not participate in canonical key resolution.
        if (resolvedTarget.kind !== "in-scope")
        {
            return;
        }

        // A missing export clause means a barrel-style wildcard re-export (export * from '...').
        // We cannot enumerate individual symbol names from this shape, so skip it.
        if (exportDeclaration.exportClause === undefined)
        {
            return;
        }

        // Only handle named exports (export { Foo, Bar as Baz } from '...').
        // Any other export clause shape cannot be reliably mapped to individual symbols.
        if (!ts.isNamedExports(exportDeclaration.exportClause))
        {
            return;
        }

        for (const exportSpecifier of exportDeclaration.exportClause.elements)
        {
            const originalExportName = exportSpecifier.propertyName?.text ?? exportSpecifier.name.text;

            importResolutionMap.recordSymbol(exportingFileRelativePath, exportSpecifier.name.text, {
                kind: "re-exported",
                imported: {
                    targetFileRelativePath: resolvedTarget.targetRelativePath,
                    originalExportName: originalExportName,
                },
            });
        }
    }
}
