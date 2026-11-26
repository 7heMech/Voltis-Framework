import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The library that speaks to a mail server is an internal detail. One
 * file imports it, the SMTP driver, and nothing of it leaves that file:
 * the driver takes and returns the module's own types, so the library can
 * be replaced, or a driver for a mail API added beside it, without an
 * application noticing. The two libraries the tests run a local mail
 * server with are held the same way, to the test helpers that wrap them,
 * and are never a dependency an application installs. These scans read
 * the real source, tests included.
 */

const PACKAGE_ROOT_PATH: string = fileURLToPath(new URL("../../../../../", import.meta.url));

/** The framework's own source and both tiers of its tests. */
const SCANNED_TREES: readonly string[] = ["src/modules", "tests"];

const SMTP_DRIVER_PATH: string = "src/modules/Mail/Drivers/Smtp/SmtpMailDriver.ts";

/** This file, which holds every form of import as text for the scan's own cases, so it is left out of the scan. */
const THIS_FILE_PATH: string = "src/modules/Mail/tests/Unit/NodemailerContainment.test.ts";

/**
 * Whether `source` imports `packageName` or a path inside it, in any
 * form: a static import or re-export, a type-only one, a side-effect
 * import, a dynamic `import()` or a `require()`. The name inside any
 * other string, or in a comment, is not an import.
 */
function importsPackage(source: string, packageName: string): boolean
{
    const specifier = `["']${packageName}(?:/[^"']*)?["']`;
    const importForms = new RegExp(
        `(?:\\bfrom\\s+${specifier})|(?:^\\s*import\\s+${specifier})|(?:\\bimport\\s*\\(\\s*${specifier})|(?:\\brequire\\s*\\(\\s*${specifier})`,
        "mu"
    );

    return importForms.test(source);
}

/** The source of every scanned file, by its path, read once for the whole file's cases. */
let scannedSources: ReadonlyMap<string, string> | null = null;

/**
 * Every `.ts` file under the scanned trees but this one, by its path
 * relative to the package root, with its source.
 */
function sourcesOfEveryScannedFile(): ReadonlyMap<string, string>
{
    if (scannedSources !== null)
    {
        return scannedSources;
    }

    const sources = new Map<string, string>();

    for (const scannedTree of SCANNED_TREES)
    {
        const glob = new Bun.Glob(`${scannedTree}/**/*.ts`);

        for (const filePath of glob.scanSync({ cwd: PACKAGE_ROOT_PATH, onlyFiles: true, dot: false, followSymlinks: false }))
        {
            if (filePath !== THIS_FILE_PATH)
            {
                sources.set(filePath, readFileSync(joinPath(PACKAGE_ROOT_PATH, filePath), "utf-8"));
            }
        }
    }

    scannedSources = sources;

    return sources;
}

/**
 * The scanned files that import `packageName`, in a fixed order. A file
 * that does not hold the name at all is passed over before the slower
 * match of an import.
 */
function filesImporting(packageName: string): readonly string[]
{
    return [...sourcesOfEveryScannedFile()]
        .filter(([, source]) => source.includes(packageName) && importsPackage(source, packageName))
        .map(([filePath]) => filePath)
        .sort();
}

describe("the import scan itself", () =>
{
    test.each([
        ["a static import", "import { createTransport } from \"nodemailer\";"],
        ["a static import in single quotes", "import { createTransport } from 'nodemailer';"],
        ["a type-only import", "import type { Transporter } from \"nodemailer\";"],
        ["a default import", "import nodemailer from \"nodemailer\";"],
        ["a re-export", "export { createTransport } from \"nodemailer\";"],
        ["a side-effect import", "import \"nodemailer\";"],
        ["a path inside the package", "import SMTPPool from \"nodemailer/lib/smtp-pool\";"],
        ["a dynamic import", "const library = await import(\"nodemailer\");"],
        ["a require", "const library = require(\"nodemailer\");"],
        ["an import written over several lines", "import {\n    createTransport,\n} from \"nodemailer\";"],
    ])("sees %s", (_label, source) =>
    {
        expect(importsPackage(source, "nodemailer")).toBe(true);
    });

    test.each([
        ["the name in a comment", "// The library, nodemailer, is imported by one file."],
        ["the name in a string that is not a specifier", "const names = [\"nodemailer\", \"createTransport\"];"],
        ["another package whose name starts the same", "import { x } from \"nodemailer-mock\";"],
        ["another package whose name ends the same", "import { x } from \"not-nodemailer\";"],
        ["a framework path that holds the name", "import { x } from \"@voltis/modules/Mail/nodemailer\";"],
    ])("does not take %s for an import", (_label, source) =>
    {
        expect(importsPackage(source, "nodemailer")).toBe(false);
    });
});

describe("the mail library's containment", () =>
{
    test("the SMTP driver is the only file of the framework and its tests that imports nodemailer, not even for a type", () =>
    {
        const scannedFiles = [...sourcesOfEveryScannedFile().keys()];

        // The scan must see the driver, the tests beside this file and the
        // feature tier, or it would pass for the wrong reason.
        expect(scannedFiles).toContain(SMTP_DRIVER_PATH);
        expect(scannedFiles).toContain("src/modules/Mail/tests/Unit/ExportSurface.test.ts");
        expect(scannedFiles.some((filePath) => filePath.startsWith("tests/Feature/"))).toBe(true);
        expect(filesImporting("nodemailer")).toEqual([SMTP_DRIVER_PATH]);
    });

    test("the driver's public methods take and return the module's own types, naming nothing of the library", () =>
    {
        const driverSource = readFileSync(joinPath(PACKAGE_ROOT_PATH, SMTP_DRIVER_PATH), "utf-8");
        const publicSignatures = driverSource.split("\n").filter((line) => /^ {4}public (?!static readonly)/u.test(line));

        expect(publicSignatures.map((line) => line.trim())).toEqual([
            "public constructor(",
            "public async send(mail: OutgoingMail, signal?: AbortSignal): Promise<DriverReceipt>",
            "public async close(): Promise<void>",
        ]);
    });

    test("the driver tells the library to read no file and fetch no URL, for the transport and for each mail", () =>
    {
        const driverSource = readFileSync(joinPath(PACKAGE_ROOT_PATH, SMTP_DRIVER_PATH), "utf-8");

        expect(driverSource.match(/disableFileAccess: true,/gu)).toHaveLength(2);
        expect(driverSource.match(/disableUrlAccess: true,/gu)).toHaveLength(2);
        expect(driverSource).not.toContain("disableFileAccess: false");
        expect(driverSource).not.toContain("disableUrlAccess: false");
    });

    test("no option of the driver turns certificate checking off", () =>
    {
        const driverSource = readFileSync(joinPath(PACKAGE_ROOT_PATH, SMTP_DRIVER_PATH), "utf-8");

        expect(driverSource).not.toContain("rejectUnauthorized");
    });
});

describe("the local mail server's libraries", () =>
{
    test.each([["smtp-server"], ["mailparser"]])("%s is imported by the test helpers in Testing/Internal/Mail/ alone, never by a test or by the module", (packageName) =>
    {
        const importingFiles = filesImporting(packageName);

        // Guards the guard: the helper that wraps the library must be seen importing it.
        expect(importingFiles).toContain("src/modules/Testing/Internal/Mail/LocalSmtpServer.ts");
        expect(importingFiles.filter((filePath) => filePath.startsWith("src/modules/Testing/Internal/Mail/") === false)).toEqual([]);
    });

    test("an application installs nodemailer with the framework, and never the two test libraries", () =>
    {
        const packageDefinition = JSON.parse(readFileSync(joinPath(PACKAGE_ROOT_PATH, "package.json"), "utf-8")) as {
            readonly dependencies?: Readonly<Record<string, string>>;
            readonly devDependencies?: Readonly<Record<string, string>>;
            readonly peerDependencies?: Readonly<Record<string, string>>;
        };
        const installedWithTheFramework = { ...packageDefinition.dependencies, ...packageDefinition.peerDependencies };

        expect(Object.hasOwn(installedWithTheFramework, "nodemailer")).toBe(true);
        expect(Object.hasOwn(installedWithTheFramework, "smtp-server")).toBe(false);
        expect(Object.hasOwn(installedWithTheFramework, "mailparser")).toBe(false);
        expect(Object.hasOwn(packageDefinition.devDependencies ?? {}, "smtp-server")).toBe(true);
        expect(Object.hasOwn(packageDefinition.devDependencies ?? {}, "mailparser")).toBe(true);
    });
});
