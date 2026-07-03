import { readdir } from "node:fs/promises";
import { join as joinPath, relative as relativePath } from "node:path";

import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";

/**
 * Knows where generated artefacts land in the userland MVC+DDD layout:
 * `modules/<Module>/Interface/<Kind>/` for module-owned artefacts and
 * `shared/Interface/<Kind>/` for shared ones. Also owns module
 * discovery (a plain directory scan — no boot needed) and the
 * fail-loud "is this a Voltis app at all?" check.
 */
export class TargetPathResolver
{
    public static readonly displayName: string = "TargetPathResolver";

    private readonly basePath: string;

    public constructor(basePath: string)
    {
        this.basePath = basePath;
    }

    public async assertVoltisAppRoot(): Promise<void>
    {
        const hasPackageJson = await Bun.file(joinPath(this.basePath, "package.json")).exists();
        const hasAppBootstrap = await Bun.file(joinPath(this.basePath, "bootstrap", "App.ts")).exists();

        if (hasPackageJson === false || hasAppBootstrap === false)
        {
            throw new NotAVoltisAppRootError(this.basePath);
        }
    }

    public moduleInterfacePath(moduleName: string, interfaceKind: string, fileName: string): string
    {
        return joinPath(this.basePath, "modules", moduleName, "Interface", interfaceKind, fileName);
    }

    public sharedInterfacePath(interfaceKind: string, fileName: string): string
    {
        return joinPath(this.basePath, "shared", "Interface", interfaceKind, fileName);
    }

    /** Module names by convention: the directory names under `modules/`. */
    public async discoverModuleNames(): Promise<readonly string[]>
    {
        try
        {
            const entries = await readdir(joinPath(this.basePath, "modules"), { withFileTypes: true });

            return entries
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
                .sort((left, right) => left.localeCompare(right));
        }
        catch
        {
            return [];
        }
    }

    public relativeToBase(absolutePath: string): string
    {
        return relativePath(this.basePath, absolutePath);
    }
}
