import { dirname as dirnamePath, resolve as resolvePath, relative as relativePath, sep } from "node:path";

export type ImportSpecifierResolution =
    | {
        readonly kind: "in-scope";
        readonly targetRelativePath: string;
    }
    | {
        readonly kind: "out-of-scope";
    };

export type PathAliasMapping = {
    readonly aliasPrefix: string;
    readonly targetBaseRelativePath: string;
};

export class ImportSpecifierResolver
{
    private readonly basePath: string;
    private readonly pathAliasMappings: readonly PathAliasMapping[];
    private readonly inScopePrefixes: readonly string[];

    public constructor(
        basePath: string,
        pathAliasMappings: readonly PathAliasMapping[],
        inScopePrefixes: readonly string[]
    )
    {
        this.basePath = basePath;
        this.pathAliasMappings = pathAliasMappings;
        this.inScopePrefixes = inScopePrefixes;
    }

    public resolve(importingFileRelativePath: string, importSpecifier: string): ImportSpecifierResolution
    {
        const absoluteTargetPath = this.resolveToAbsolutePath(importingFileRelativePath, importSpecifier);

        if (absoluteTargetPath === null)
        {
            return { kind: "out-of-scope" };
        }

        const targetRelativePath = this.normaliseRelativePath(absoluteTargetPath);

        if (targetRelativePath === null)
        {
            return { kind: "out-of-scope" };
        }

        if (!this.isInScope(targetRelativePath))
        {
            return { kind: "out-of-scope" };
        }

        return {
            kind: "in-scope",
            targetRelativePath: this.canonicaliseFileExtension(targetRelativePath),
        };
    }

    private resolveToAbsolutePath(importingFileRelativePath: string, importSpecifier: string): string | null
    {
        if (importSpecifier.startsWith("./") || importSpecifier.startsWith("../"))
        {
            const importingFileAbsoluteDirectory = dirnamePath(resolvePath(this.basePath, importingFileRelativePath));
            return resolvePath(importingFileAbsoluteDirectory, importSpecifier);
        }

        for (const pathAliasMapping of this.pathAliasMappings)
        {
            if (!this.matchesAlias(importSpecifier, pathAliasMapping.aliasPrefix))
            {
                continue;
            }

            const strippedSuffix = this.stripAliasPrefix(importSpecifier, pathAliasMapping.aliasPrefix);
            return resolvePath(this.basePath, pathAliasMapping.targetBaseRelativePath, strippedSuffix);
        }

        // Import specifier is neither a relative path nor a known path alias —
        // likely a bare package import (e.g. 'typescript', 'bun', 'voltis/http').
        // These cannot be resolved to a local file path and are always out-of-scope.
        return null;
    }

    private matchesAlias(importSpecifier: string, aliasPrefix: string): boolean
    {
        // Wildcard aliases (e.g. "@modules/*") match any import starting with the base prefix.
        // We slice off the trailing "*" to get the base, then test that the specifier starts with it.
        // Exact aliases (e.g. "@app") are matched with a plain equality check.
        if (aliasPrefix.endsWith("/*"))
        {
            const basePrefix = aliasPrefix.slice(0, -1);
            return importSpecifier.startsWith(basePrefix);
        }

        return importSpecifier === aliasPrefix;
    }

    private stripAliasPrefix(importSpecifier: string, aliasPrefix: string): string
    {
        if (aliasPrefix.endsWith("/*"))
        {
            return importSpecifier.slice(aliasPrefix.length - 1);
        }

        return "";
    }

    private normaliseRelativePath(absolutePath: string): string | null
    {
        const rawRelativePath = relativePath(this.basePath, absolutePath);

        // If the resolved path escapes the basePath (starts with ".."), it is outside the project root.
        // This can happen with symlinks or misconfigured aliases — treat as unresolvable.
        if (rawRelativePath.startsWith(".."))
        {
            return null;
        }

        // Normalise OS-specific path separators (backslash on Windows) to forward slashes
        // so all canonical keys are consistent regardless of the OS the project runs on.
        return rawRelativePath.split(sep).join("/");
    }

    private isInScope(relativeTargetPath: string): boolean
    {
        for (const inScopePrefix of this.inScopePrefixes)
        {
            if (relativeTargetPath === inScopePrefix)
            {
                return true;
            }

            if (relativeTargetPath.startsWith(`${inScopePrefix}/`))
            {
                return true;
            }
        }

        return false;
    }

    private canonicaliseFileExtension(targetRelativePath: string): string
    {
        if (targetRelativePath.endsWith(".ts"))
        {
            return targetRelativePath;
        }

        if (targetRelativePath.endsWith(".tsx"))
        {
            return targetRelativePath;
        }

        return `${targetRelativePath}.ts`;
    }
}
