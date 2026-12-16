import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { DeclarationCheck } from "../DeclarationCheck";
import type { DeclarationCheckResult } from "../Types/DeclarationCheckResult";

/**
 * The declaration check, run with the real compiler over a small
 * package written for each case. The check exists to catch a refusal
 * the source's types make and its declarations lose, which nothing in
 * a package's own type-check shows. So each case writes a class whose
 * refusal rests on a field that only carries a type, with a test that
 * expects the refusal, and this file pins that the check passes while
 * the field is `protected` and fails, naming the test, once it is
 * `private`. Every case runs the compiler, so every case is slow-gated.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);
const COMPILER_CASE_TIMEOUT_MS = 60_000;
const FRAMEWORK_NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));

const SAMPLE_MANIFEST = JSON.stringify({
    name: "sample",
    type: "module",
    imports: { "#sample/*": "./src/*.ts" },
    exports: { ".": "./src/main.ts" },
});

const SAMPLE_TSCONFIG = JSON.stringify({
    compilerOptions: {
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        strict: true,
        noEmit: true,
        types: [],
    },
});

/**
 * A lock that can be entered only while it is open. `enter()` asks for
 * an open lock through its `this` type, and the two kinds of lock
 * differ only in the type of the field that carries `Opened`. So the
 * refusal of a closed lock stands or falls with that field's type.
 */
function lockSourceWith(fieldAccess: "private" | "protected"): string
{
    return [
        "export class Lock<Opened extends boolean>",
        "{",
        `    declare ${fieldAccess} readonly openedVariance: () => Opened;`,
        "",
        "    public static opened(): Lock<true>",
        "    {",
        "        return new Lock<true>();",
        "    }",
        "",
        "    public static closed(): Lock<false>",
        "    {",
        "        return new Lock<false>();",
        "    }",
        "",
        "    public enter(this: Lock<true>): string",
        "    {",
        "        return \"entered\";",
        "    }",
        "}",
        "",
    ].join("\n");
}

const MAIN_SOURCE = "export { Lock } from \"#sample/Lock\";\n";

/**
 * A test helper. It is not published, so it has no declaration, and
 * the test below imports it through the package's private path.
 */
const HELPER_SOURCE = [
    "import { Lock } from \"#sample/Lock\";",
    "",
    "export function closedLock(): Lock<false>",
    "{",
    "    return Lock.closed();",
    "}",
    "",
].join("\n");

const LOCK_TEST_SOURCE = [
    "import { Lock } from \"#sample/Lock\";",
    "import { Lock as LockByPackageName } from \"sample\";",
    "import { closedLock } from \"#sample/tests/Support/closedLock\";",
    "",
    "Lock.opened().enter();",
    "LockByPackageName.opened().enter();",
    "",
    "// @ts-expect-error — a closed lock cannot be entered",
    "Lock.closed().enter();",
    "",
    "// @ts-expect-error — nor one imported by the package's name",
    "LockByPackageName.closed().enter();",
    "",
    "// @ts-expect-error — nor one a helper hands over",
    "closedLock().enter();",
    "",
].join("\n");

let temporaryRoots: string[] = [];

afterEach(async () =>
{
    await Promise.all(temporaryRoots.map((temporaryRoot) => rm(temporaryRoot, { recursive: true, force: true })));
    temporaryRoots = [];
});

async function writeSamplePackage(sourceFilesByRelativePath: Readonly<Record<string, string>>): Promise<string>
{
    const temporaryRoot = await realpath(await mkdtemp(joinPath(tmpdir(), "voltis-release-declaration-check-")));

    temporaryRoots.push(temporaryRoot);

    const packageRoot = joinPath(temporaryRoot, "package");
    const filesByRelativePath: Record<string, string> = {
        "package.json": SAMPLE_MANIFEST,
        "tsconfig.json": SAMPLE_TSCONFIG,
        "src/main.ts": MAIN_SOURCE,
        "src/tests/Support/closedLock.ts": HELPER_SOURCE,
        "src/tests/Lock.types.test.ts": LOCK_TEST_SOURCE,
        ...sourceFilesByRelativePath,
    };

    for (const [relativePath, contents] of Object.entries(filesByRelativePath))
    {
        const absolutePath = joinPath(packageRoot, relativePath);

        await mkdir(dirnamePath(absolutePath), { recursive: true });
        await writeFile(absolutePath, contents, "utf-8");
    }

    return packageRoot;
}

async function checkDeclarationsOf(packageRoot: string): Promise<DeclarationCheckResult>
{
    return new DeclarationCheck({
        packageRootPath: packageRoot,
        nodeModulesPath: FRAMEWORK_NODE_MODULES,
        checkedSourceGlobs: ["src/tests/**/*.ts"],
    }).run();
}

describe("DeclarationCheck", () =>
{
    slowTest("passes while the declarations refuse what the tests expect refused: the type-carrying field is protected", async () =>
    {
        const packageRoot = await writeSamplePackage({ "src/Lock.ts": lockSourceWith("protected") });

        // Passing also shows that the helper, which has no declaration,
        // was found at its source: an import that resolved nowhere would
        // be an error.
        expect(await checkDeclarationsOf(packageRoot)).toEqual({ outcome: "passed" });
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("fails once the field is private: the declarations drop its type, so each expected refusal is reported as unused", async () =>
    {
        const packageRoot = await writeSamplePackage({ "src/Lock.ts": lockSourceWith("private") });

        const result = await checkDeclarationsOf(packageRoot);

        if (result.outcome !== "failed")
        {
            throw new Error(`The check ended '${result.outcome}', where a lost refusal should have failed it.`);
        }

        const compilerErrors = result.diagnostics.filter((diagnostic) => diagnostic.includes("error TS"));

        // One for the import through the private path, one for the
        // import by the package's name and one for the helper's lock:
        // every way the tests reach the class reads the declaration.
        expect(compilerErrors).toHaveLength(3);
        expect(compilerErrors.every(
            (compilerError) => compilerError.includes("Lock.types.test.ts") && compilerError.includes("error TS2578")
        )).toBe(true);
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("reports the declarations as not built, checking nothing, when the published source does not type-check", async () =>
    {
        const packageRoot = await writeSamplePackage({
            "src/Lock.ts": lockSourceWith("protected"),
            "src/GuestCount.ts": "export const guestCount: number = \"not a number\";\n",
        });

        const result = await checkDeclarationsOf(packageRoot);

        if (result.outcome !== "declarations-not-built")
        {
            throw new Error(`The check ended '${result.outcome}', where the declaration build should have failed.`);
        }

        expect(result.diagnostics.some(
            (diagnostic) => diagnostic.includes("GuestCount.ts") && diagnostic.includes("error TS2322")
        )).toBe(true);
    }, COMPILER_CASE_TIMEOUT_MS);

    slowTest("fails on an error the tests do not expect, as the package's own type-check would", async () =>
    {
        const packageRoot = await writeSamplePackage({
            "src/Lock.ts": lockSourceWith("protected"),
            "src/tests/Wrong.test.ts": "import { Lock } from \"#sample/Lock\";\n\nexport const entered: number = Lock.opened().enter();\n",
        });

        const result = await checkDeclarationsOf(packageRoot);

        if (result.outcome !== "failed")
        {
            throw new Error(`The check ended '${result.outcome}', where a type error in a test should have failed it.`);
        }

        expect(result.diagnostics.some(
            (diagnostic) => diagnostic.includes("Wrong.test.ts") && diagnostic.includes("error TS2322")
        )).toBe(true);
    }, COMPILER_CASE_TIMEOUT_MS);
});
