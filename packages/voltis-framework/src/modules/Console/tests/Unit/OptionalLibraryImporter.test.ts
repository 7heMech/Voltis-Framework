import { beforeEach, describe, expect, test } from "bun:test";

import { OptionalLibraryImporter } from "@voltis/modules/Console/Io/OptionalLibraryImporter";

/**
 * The single lazy-import gate for the console UX libraries. The
 * contract under test: module-not-found degrades silently (the designed
 * production-external path), everything else degrades too but surfaces
 * a warning naming the package — once per package per process.
 */
type WarningLog = {
    readonly writeWarning: (message: string) => void;
    readonly warnings: string[];
};

function createWarningLog(): WarningLog
{
    const warnings: string[] = [];

    return {
        writeWarning: (message) => { warnings.push(message); },
        warnings: warnings,
    };
}

beforeEach(() => {
    OptionalLibraryImporter.resetReportedPackagesForTesting();
});

describe("OptionalLibraryImporter", () => {
    describe("successful import", () => {
        test("returns the module untouched and writes no warning", async () => {
            const log = createWarningLog();
            const module = { probe: "loaded" };

            const imported = await OptionalLibraryImporter.import(
                "probe-package",
                () => Promise.resolve(module),
                log.writeWarning
            );

            expect(imported).toBe(module);
            expect(log.warnings).toHaveLength(0);
        });
    });

    describe("module not found — the designed production-external path", () => {
        test("a genuinely missing package resolves to null with no warning — Bun's real ResolveMessage carries ERR_MODULE_NOT_FOUND", async () => {
            const log = createWarningLog();
            // A variable specifier keeps tsc from resolving the module at
            // compile time; at runtime Bun rejects with its ResolveMessage.
            const missingSpecifier = "@voltis-internal/definitely-missing-probe";

            const imported = await OptionalLibraryImporter.import(
                "@voltis-internal/definitely-missing-probe",
                () => import(missingSpecifier),
                log.writeWarning
            );

            expect(imported).toBeNull();
            expect(log.warnings).toHaveLength(0);
        });

        test("any rejection carrying code ERR_MODULE_NOT_FOUND is treated as absent — even when it is not an Error instance", async () => {
            // Bun's ResolveMessage is NOT instanceof Error; the code is the
            // stable discriminator across Bun and Node.
            const log = createWarningLog();
            const resolveStyleRejection = { code: "ERR_MODULE_NOT_FOUND", message: "Cannot find package 'x'" };

            const imported = await OptionalLibraryImporter.import(
                "x",
                () => Promise.reject(resolveStyleRejection),
                log.writeWarning
            );

            expect(imported).toBeNull();
            expect(log.warnings).toHaveLength(0);
        });
    });

    describe("present-but-broken — degrades AND surfaces the failure", () => {
        test("a non-resolve rejection returns null and warns once, naming the package and the underlying reason", async () => {
            const log = createWarningLog();

            const imported = await OptionalLibraryImporter.import(
                "ora",
                () => Promise.reject(new Error("SyntaxError: unexpected token in node_modules/ora/index.js")),
                log.writeWarning
            );

            expect(imported).toBeNull();
            expect(log.warnings).toHaveLength(1);
            expect(log.warnings[0]).toContain("'ora' package is installed but failed to load");
            expect(log.warnings[0]).toContain("falling back to plain output");
            expect(log.warnings[0]).toContain("unexpected token in node_modules/ora/index.js");
        });

        test("a non-Error rejection value is stringified into the reason rather than crashing the warning path", async () => {
            const log = createWarningLog();

            const imported = await OptionalLibraryImporter.import(
                "figlet",
                () => Promise.reject("plain string failure"),
                log.writeWarning
            );

            expect(imported).toBeNull();
            expect(log.warnings).toHaveLength(1);
            expect(log.warnings[0]).toContain("plain string failure");
        });

        test("warns once per package per process — a loop of imports cannot spam", async () => {
            const log = createWarningLog();
            const brokenImporter = (): Promise<never> => Promise.reject(new Error("boom"));

            await OptionalLibraryImporter.import("cli-progress", brokenImporter, log.writeWarning);
            await OptionalLibraryImporter.import("cli-progress", brokenImporter, log.writeWarning);
            await OptionalLibraryImporter.import("cli-progress", brokenImporter, log.writeWarning);

            expect(log.warnings).toHaveLength(1);
        });

        test("different packages warn independently — the dedupe is per package, not global", async () => {
            const log = createWarningLog();
            const brokenImporter = (): Promise<never> => Promise.reject(new Error("boom"));

            await OptionalLibraryImporter.import("ora", brokenImporter, log.writeWarning);
            await OptionalLibraryImporter.import("listr2", brokenImporter, log.writeWarning);

            expect(log.warnings).toHaveLength(2);
            expect(log.warnings[0]).toContain("'ora'");
            expect(log.warnings[1]).toContain("'listr2'");
        });

        test("resetReportedPackagesForTesting clears the dedupe so isolated tests can re-assert warnings", async () => {
            const log = createWarningLog();
            const brokenImporter = (): Promise<never> => Promise.reject(new Error("boom"));

            await OptionalLibraryImporter.import("ora", brokenImporter, log.writeWarning);
            OptionalLibraryImporter.resetReportedPackagesForTesting();
            await OptionalLibraryImporter.import("ora", brokenImporter, log.writeWarning);

            expect(log.warnings).toHaveLength(2);
        });
    });
});
