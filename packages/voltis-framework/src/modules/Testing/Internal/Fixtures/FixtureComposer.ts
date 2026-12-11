import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, resolve as resolvePath, sep as pathSeparator } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One file to overwrite on top of the base fixture. Prefer `{ copyFrom }`:
 * a real `.ts` file is type-checked, syntax-highlighted, refactorable, and
 * greppable, where inline source is none of those. Inline source earns its
 * place only when the file's contents are GENERATED — a validation matrix
 * whose value under test differs per case, where committing a file per
 * permutation would be worse than the duplication it replaced.
 */
export type FixtureOverride =
    | { readonly copyFrom: string }
    | { readonly inlineSource: string };

/**
 * The files to overwrite on top of the base fixture, keyed by their path
 * relative to the app root (e.g. `"config/app.ts"`), so a scenario states
 * only what makes it different.
 */
export type FixtureOverrides = Readonly<Record<string, FixtureOverride>>;

export type FixtureComposerOptions = {
    /** Absolute path of the directory holding this tier's committed fixtures. */
    readonly fixturesRootPath: string;
    /**
     * Prefix for the temp directories composed roots land in — `voltis-<scope>-`
     * so a stray directory is traceable to the suite that composed it.
     */
    readonly temporaryDirectoryPrefix: string;
};

/** An override whose key has been validated and resolved inside the composed root. */
type ResolvedOverride = {
    readonly relativeKey: string;
    readonly absolutePath: string;
    readonly override: FixtureOverride;
};

/**
 * Composes a bootable app fixture at runtime: copy a committed base fixture
 * into a fresh temp directory, then overwrite only the files a scenario
 * actually varies.
 *
 * Why this exists: a bootable app needs every required `config/*.ts` file
 * present, so a committed folder per scenario duplicates a whole app to vary
 * one value. Scenarios that differ by a single config block are the
 * overwhelming majority, and the duplication buries the one line that
 * matters. Composing also makes "a new required config file" a one-place
 * change: the base fixture gains it once and every composed scenario
 * inherits it.
 *
 * A composed fixture also fixes a subtler problem. Bun caches a dynamically
 * imported module per ABSOLUTE PATH, so the first boot of a committed
 * fixture directory freezes any `env()`-derived value in its config for the
 * rest of the test process — which is why committed scenarios must hardcode
 * literals and cannot be re-parameterised per test. Each composed fixture
 * lands on a unique temp path, so its config is imported fresh every time
 * and env-driven values behave as they would in a real app.
 *
 * Committed fixtures remain the right choice when the scenario IS the tree —
 * a mock app whose modules, routes, and structure are the thing under test,
 * where browsable version-controlled files are clearer than runtime writes.
 * Reach for a composed fixture when a scenario is "the base app, but with
 * this one value different".
 *
 * Alias resolution: the framework's files import each other through
 * `#voltis/*`, which the framework's `package.json` declares for its own
 * files. A composed app lives outside the package, so its files are not
 * the framework's, and those imports do not resolve from them. `compose()`
 * therefore writes a generated `tsconfig.json` into the composed root
 * mapping `#voltis/*` to the framework's absolute `src/` directory. Bun
 * resolves `paths` from the imported file's nearest tsconfig, which makes
 * the alias work natively for in-process dynamic imports AND for a
 * subprocess booted inside the composed root — while every copied and
 * overridden file keeps its contents byte-for-byte: the composer never
 * edits what it copies.
 *
 * Each test tier binds its own instance to its fixtures root (the feature
 * tier's binding is `tests/Feature/Support/FeatureFixtureComposer.ts`);
 * cleanup is tier-agnostic — see {@link FixtureComposer.removeAll}.
 */
export class FixtureComposer
{
    public static readonly displayName: string = "FixtureComposer";

    // One registry across every tier's instance, so whichever harness's
    // afterEach runs, no composed root outlives the test that asked for it.
    private static readonly composedRoots: string[] = [];

    // The composer owns module resolution inside a composed root, so this
    // file name is reserved: a base fixture carrying its own tsconfig, or an
    // override targeting it, would silently fight the generated mapping.
    private static readonly GENERATED_TSCONFIG_FILE_NAME: string = "tsconfig.json";

    private readonly fixturesRootPath: string;
    private readonly temporaryDirectoryPrefix: string;

    public constructor(options: FixtureComposerOptions)
    {
        this.fixturesRootPath = options.fixturesRootPath;
        this.temporaryDirectoryPrefix = options.temporaryDirectoryPrefix;
    }

    /**
     * Copy `baseFixtureName` (resolved inside this instance's fixtures root)
     * into a fresh temp directory, leaving out any `storage/` folder the
     * base carries, write the generated tsconfig, validate and apply the
     * overrides, and return the absolute path of the composed app.
     */
    public async compose(baseFixtureName: string, overrides: FixtureOverrides = {}): Promise<string>
    {
        const baseFixturePath = await this.resolveBaseFixturePath(baseFixtureName);

        // Canonicalised via realpath so every path derived from the root
        // compares by strict equality even when the OS temp directory sits
        // behind a symlink (macOS's /var -> /private/var).
        const composedRoot = await realpath(
            await mkdtemp(joinPath(tmpdir(), this.temporaryDirectoryPrefix))
        );
        FixtureComposer.composedRoots.push(composedRoot);

        const resolvedOverrides = FixtureComposer.resolveOverridesInsideRoot(composedRoot, overrides);

        // The base's storage/ folder is never copied. A committed base can
        // carry one, left by a run that booted it in place (a dependency map
        // cache, or the server.pid of a run that was interrupted), and a
        // composed app given it would start with state no real app starts
        // with: a recycled pid can make the single-instance guard refuse to
        // boot it. Since the copy never reads the folder, it is also safe
        // while another test file, running at the same time, creates or
        // deletes it.
        const baseStorageFolderPath = joinPath(baseFixturePath, "storage");

        await cp(baseFixturePath, composedRoot, {
            recursive: true,
            filter: function copiesAllButTheBaseStorageFolder(sourcePath: string): boolean
            {
                return sourcePath !== baseStorageFolderPath;
            },
        });

        await FixtureComposer.assertBaseCarriesNoTsconfig(baseFixtureName, composedRoot);
        await FixtureComposer.writeGeneratedTsconfig(composedRoot);

        for (const resolvedOverride of resolvedOverrides)
        {
            const contents = "copyFrom" in resolvedOverride.override
                ? await FixtureComposer.readOverrideSource(
                    resolvedOverride.relativeKey,
                    resolvedOverride.override.copyFrom
                )
                : resolvedOverride.override.inlineSource;

            await mkdir(dirnamePath(resolvedOverride.absolutePath), { recursive: true });
            await writeFile(resolvedOverride.absolutePath, contents, "utf-8");
        }

        return composedRoot;
    }

    /**
     * Remove every directory composed so far, by any instance. Called from
     * each tier's per-test isolation (the feature harness's
     * `installIsolation()`, a module suite's own `afterEach`); a composed
     * fixture never outlives the test that asked for it.
     */
    public static async removeAll(): Promise<void>
    {
        const rootsToRemove = [...FixtureComposer.composedRoots];
        FixtureComposer.composedRoots.length = 0;

        await Promise.all(
            rootsToRemove.map((composedRoot) => rm(composedRoot, { recursive: true, force: true }))
        );
    }

    private async resolveBaseFixturePath(baseFixtureName: string): Promise<string>
    {
        const baseFixturePath = joinPath(this.fixturesRootPath, baseFixtureName);

        let baseStats;
        
        try
        {
            baseStats = await stat(baseFixturePath);
        }
        catch (statError)
        {
            throw new Error(
                `Cannot compose from base fixture "${baseFixtureName}": ` +
                `no committed fixture exists at ${baseFixturePath}.`,
                { cause: statError }
            );
        }

        if (baseStats.isDirectory() === false)
        {
            throw new Error(
                `Cannot compose from base fixture "${baseFixtureName}": ` +
                `${baseFixturePath} is a file, not a fixture directory.`
            );
        }

        return baseFixturePath;
    }

    /**
     * Validate every override key against its resolved destination, so the
     * guards hold for what a key MEANS rather than how it is spelled: a key
     * that normalises out of the composed root (`"../escaped.ts"`) would be
     * written somewhere the cleanup registry never reclaims, and a key that
     * normalises onto the generated tsconfig (`"./tsconfig.json"`,
     * `"config/../tsconfig.json"`) would silently clobber the `#voltis/*`
     * mapping and surface later as an unresolvable alias.
     */
    private static resolveOverridesInsideRoot(
        composedRoot: string,
        overrides: FixtureOverrides
    ): readonly ResolvedOverride[]
    {
        return Object.entries(overrides).map(([relativeKey, override]) => {
            const absolutePath = resolvePath(composedRoot, relativeKey);

            const staysInsideComposedRoot = absolutePath.startsWith(`${composedRoot}${pathSeparator}`);
            if (staysInsideComposedRoot === false)
            {
                throw new Error(
                    `Override key "${relativeKey}" resolves outside the composed app root — ` +
                    `override keys must be app-relative paths like "config/app.ts".`
                );
            }

            const normalisedRelativePath = absolutePath.slice(composedRoot.length + 1);
            if (normalisedRelativePath === FixtureComposer.GENERATED_TSCONFIG_FILE_NAME)
            {
                throw new Error(
                    `An override may not target "${FixtureComposer.GENERATED_TSCONFIG_FILE_NAME}": ` +
                    `the composer generates that file to resolve "#voltis/*" inside the composed root.`
                );
            }

            return { relativeKey: relativeKey, absolutePath: absolutePath, override: override };
        });
    }

    private static async readOverrideSource(relativeKey: string, copyFromPath: string): Promise<string>
    {
        try
        {
            return await readFile(copyFromPath, "utf-8");
        }
        catch (readError)
        {
            throw new Error(
                `Override "${relativeKey}" has no readable source file at ${copyFromPath}.`,
                { cause: readError }
            );
        }
    }

    private static async assertBaseCarriesNoTsconfig(baseFixtureName: string, composedRoot: string): Promise<void>
    {
        const copiedTsconfigExists = await Bun.file(
            joinPath(composedRoot, FixtureComposer.GENERATED_TSCONFIG_FILE_NAME)
        ).exists();

        if (copiedTsconfigExists)
        {
            throw new Error(
                `Base fixture "${baseFixtureName}" carries its own ` +
                `"${FixtureComposer.GENERATED_TSCONFIG_FILE_NAME}", which the composer would overwrite ` +
                `with its generated one. Composition bases must leave module resolution to the composer.`
            );
        }
    }

    private static async writeGeneratedTsconfig(composedRoot: string): Promise<void>
    {
        const generatedTsconfig = {
            compilerOptions: {
                baseUrl: ".",
                paths: {
                    "#voltis/*": [joinPath(FixtureComposer.frameworkSourceRootPath(), "*")],
                },
            },
        };

        await writeFile(
            joinPath(composedRoot, FixtureComposer.GENERATED_TSCONFIG_FILE_NAME),
            `${JSON.stringify(generatedTsconfig, null, 4)}\n`,
            "utf-8"
        );
    }

    private static frameworkSourceRootPath(): string
    {
        // The framework's package.json maps `#voltis/*` to `src/*.ts`; this file
        // sits at src/modules/Testing/Internal/Fixtures/, four levels below src/.
        return fileURLToPath(new URL("../../../..", import.meta.url));
    }
}
