import { readdir } from "node:fs/promises";
import { join as joinPath, relative as relativePath, resolve as resolvePath, sep as pathSeparator } from "node:path";

import { GeneratorPathEscapeError } from "@voltis/modules/Console/Errors/GeneratorPathEscapeError";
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
        return this.assertContainedIn(
            joinPath(this.basePath, "modules"),
            joinPath(this.basePath, "modules", moduleName, "Interface", interfaceKind, fileName)
        );
    }

    public sharedInterfacePath(interfaceKind: string, fileName: string): string
    {
        return this.assertContainedIn(
            joinPath(this.basePath, "shared"),
            joinPath(this.basePath, "shared", "Interface", interfaceKind, fileName)
        );
    }

    /**
     * Containment belt for the write boundary: a composed target must
     * stay inside the app branch it aims at (`modules/` or `shared/`).
     * Upstream validation (class-name regex, module membership against
     * real directories) makes an escape unconstructible today — the
     * assertion exists so a future loosening of either validator can
     * never silently become a write outside the intended tree.
     */
    private assertContainedIn(containmentPath: string, candidatePath: string): string
    {
        const resolvedTarget = resolvePath(candidatePath);
        const resolvedContainment = resolvePath(containmentPath);

        if (resolvedTarget.startsWith(`${resolvedContainment}${pathSeparator}`) === false)
        {
            throw new GeneratorPathEscapeError(candidatePath, containmentPath);
        }

        return resolvedTarget;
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
