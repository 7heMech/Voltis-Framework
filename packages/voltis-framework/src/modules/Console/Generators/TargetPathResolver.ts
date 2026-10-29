import { readdir } from "node:fs/promises";
import { join as joinPath, relative as relativePath, resolve as resolvePath, sep as pathSeparator } from "node:path";

import { GeneratorPathEscapeError } from "@voltis/modules/Console/Errors/GeneratorPathEscapeError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";

/**
 * Knows where generated artefacts land in the userland MVC+DDD layout:
 * `modules/<Module>/<directory…>/` for module-owned artefacts and
 * `shared/<directory…>/` for shared ones, the directory being whatever
 * layer and kind the generator declares (`Interface/Commands`,
 * `Infrastructure/Persistence/Schema`, …). Also owns module
 * discovery (a plain directory scan — no boot needed), the
 * case-sensitive check of whether a file exists under the name a
 * generator gives it, and the fail-loud "is this a Voltis app at
 * all?" check.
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

    /** `modules/<Module>/<directorySegments…>/<fileName>`, held inside `modules/`. */
    public modulePath(moduleName: string, directorySegments: readonly string[], fileName: string): string
    {
        return this.assertContainedIn(
            joinPath(this.basePath, "modules"),
            joinPath(this.basePath, "modules", moduleName, ...directorySegments, fileName)
        );
    }

    /** `shared/<directorySegments…>/<fileName>`, held inside `shared/`. */
    public sharedPath(directorySegments: readonly string[], fileName: string): string
    {
        return this.assertContainedIn(
            joinPath(this.basePath, "shared"),
            joinPath(this.basePath, "shared", ...directorySegments, fileName)
        );
    }

    /**
     * Containment belt for the write boundary: a composed target must
     * stay inside the app branch it aims at (`modules/` or `shared/`).
     * The framework's own generators never escape — the class-name
     * regex and module membership against real directories keep them
     * in — but a custom generator's `targetDirectory()` segments or
     * `deriveClassName()` override can, and this check refuses the
     * target before anything is written.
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
