import { existsSync, readdirSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import {
    basename as basenamePath,
    dirname as dirnamePath,
    join as joinPath,
    relative as relativePath,
    resolve as resolvePath,
    sep as pathSeparator,
} from "node:path";

import { GeneratorPathEscapeError } from "#voltis/modules/Console/Errors/GeneratorPathEscapeError";
import { NotAVoltisAppRootError } from "#voltis/modules/Console/Errors/NotAVoltisAppRootError";

export type TargetPathResolverOptions = {
    /**
     * Test seam only: the filesystem's own lookup of a path, which
     * `existsCaseSensitively()` asks before it reads the directory's
     * listing, overridden so a test can model a disk that matches
     * names case-insensitively on one that does not. Production
     * callers never pass it — the resolver looks paths up with
     * `existsSync`.
     */
    readonly pathExists?: (absolutePath: string) => boolean;
};

/**
 * Knows where generated artefacts land in the userland MVC+DDD layout:
 * `modules/<Module>/<directory…>/` for module-owned artefacts and
 * `shared/<directory…>/` for shared ones, the directory being whatever
 * layer and kind the generator declares (`Interface/Commands`,
 * `Infrastructure/Persistence/Schema`, …). Also owns module
 * discovery (a plain directory scan — no boot needed), the
 * case-sensitive check of whether a file exists under the name a
 * generator gives it, the lookup of a file that holds that name under
 * another casing, and the fail-loud "is this a Voltis app at all?"
 * check.
 */
export class TargetPathResolver
{
    public static readonly displayName: string = "TargetPathResolver";

    private readonly basePath: string;

    /** The filesystem's own lookup of a path: `existsSync`, unless a test models another disk. */
    private readonly pathExists: (absolutePath: string) => boolean;

    public constructor(basePath: string, options: TargetPathResolverOptions = {})
    {
        this.basePath = basePath;
        this.pathExists = options.pathExists ?? existsSync;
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
     * Whether the file `absolutePath` names exists under exactly that
     * name: the filesystem finds it — a dangling link or a missing
     * directory it does not — and its directory lists it cased as
     * given. A disk that matches names case-insensitively, as macOS's
     * does by default, finds `PostsTable.ts` for `POSTSTable.ts`, and
     * an import written for the second then fails on a case-sensitive
     * disk. The file's own name is compared exactly, character for
     * character, with no case folding or Unicode normalisation; the
     * directories above it are found as the filesystem finds them.
     * Throws the filesystem's own error when the directory cannot be
     * listed — one that can be searched but not read, say.
     */
    public existsCaseSensitively(absolutePath: string): boolean
    {
        if (this.pathExists(absolutePath) === false)
        {
            return false;
        }

        return readdirSync(dirnamePath(absolutePath)).includes(basenamePath(absolutePath));
    }

    /**
     * The file whose name differs from the one `absolutePath` gives
     * only in case, when no file bears exactly that name
     * (`existsCaseSensitively`): `PostsTable.ts` for `POSTSTable.ts`.
     * `null` when a file bears the name, when the directory is missing,
     * and when no file in it differs from the name in case alone; the
     * first the directory lists when several do. Names are compared
     * lower-cased, with no Unicode normalisation, and the exact name,
     * even as a dangling link, is never its own conflict. Throws the
     * filesystem's own error when the directory exists but cannot be
     * listed.
     */
    public findCaseConflict(absolutePath: string): string | null
    {
        if (this.existsCaseSensitively(absolutePath))
        {
            return null;
        }

        const directoryPath = dirnamePath(absolutePath);

        if (existsSync(directoryPath) === false || statSync(directoryPath).isDirectory() === false)
        {
            return null;
        }

        const namedFileName = basenamePath(absolutePath);
        const conflictingFileName = readdirSync(directoryPath).find(
            (entryName) => entryName !== namedFileName && entryName.toLowerCase() === namedFileName.toLowerCase()
        );

        return conflictingFileName === undefined ? null : joinPath(directoryPath, conflictingFileName);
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
