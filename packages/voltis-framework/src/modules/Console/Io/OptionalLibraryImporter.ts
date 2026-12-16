import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * The one lazy-import gate for the console UX libraries (`ora`,
 * `cli-progress`, `listr2`, `@clack/prompts`, `figlet`). Every site
 * that degrades when its library is missing routes the import through
 * here so the two failure kinds are never conflated:
 *
 * - **Module not found** — the designed path. The UX packages are
 *   marked external in production bundles and deliberately not
 *   installed there, so absence is expected and degrades silently.
 * - **Anything else** (package present but broken: corrupted install,
 *   incompatible version, import-time crash) — still degrades, because
 *   a cosmetic library must never take a command down, but the failure
 *   is surfaced through the supplied warning writer so the operator
 *   can see WHY output fell back to plain mode. Warned once per
 *   package per process, so a loop of spinners cannot spam.
 *
 * Call sites keep their `import("...")` specifier as a literal inside
 * the `importLibrary` thunk — the bundler's static analysis (and the
 * `--external` marking in `voltis build`) depends on seeing it there.
 */
export class OptionalLibraryImporter
{
    public static readonly displayName: string = "OptionalLibraryImporter";

    private static readonly reportedBrokenPackages = new Set<string>();

    public static async import<ModuleType>(
        packageName: string,
        importLibrary: () => Promise<ModuleType>,
        writeWarning: (message: string) => void
    ): Promise<ModuleType | null>
    {
        try
        {
            return await importLibrary();
        }
        catch (importError)
        {
            if (OptionalLibraryImporter.isModuleNotFound(importError))
            {
                return null;
            }

            if (OptionalLibraryImporter.reportedBrokenPackages.has(packageName) === false)
            {
                OptionalLibraryImporter.reportedBrokenPackages.add(packageName);

                const reason = ThrownValueDescriber.messageOf(importError);
                writeWarning(
                    `The '${packageName}' package is installed but failed to load — falling back to ` +
                    `plain output. Reason: ${reason}`
                );
            }

            return null;
        }
    }

    /**
     * Bun rejects an unresolvable dynamic import with a `ResolveMessage`
     * (not an `Error` instance) carrying `code: "ERR_MODULE_NOT_FOUND"`;
     * Node uses the same code on a real `Error`. The code is the one
     * stable discriminator across both.
     */
    private static isModuleNotFound(importError: unknown): boolean
    {
        return typeof importError === "object"
            && importError !== null
            && (importError as { code?: unknown }).code === "ERR_MODULE_NOT_FOUND";
    }

    /** Test-only: clears the once-per-process warning dedupe. */
    public static resetReportedPackagesForTesting(): void
    {
        OptionalLibraryImporter.reportedBrokenPackages.clear();
    }
}
