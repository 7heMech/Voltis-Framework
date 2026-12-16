import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "#voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";

/**
 * The two kinds of check the stub checker gained for the view layer's
 * type tests: a run with compiler options laid over the template's, and
 * a run as an app's front-end type-check. Each runs the real compiler,
 * so each case is slow-gated. Its server-side check is exercised by the
 * generator and template suites that use it.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const FRAMEWORK_NODE_MODULES = fileURLToPath(new URL("../../../../../node_modules/typescript/package.json", import.meta.url));

describe("GeneratedStubTypeChecker", () =>
{
    slowTest("compiler options given are laid over the template's, so one source can be checked under both settings", async () =>
    {
        const checker = new GeneratedStubTypeChecker();
        const source = { "shared/Optional.ts": "export type Shape = { readonly note?: string };\nexport const shape: Shape = { note: undefined };\n" };

        expect(await checker.check(source)).toEqual({ outcome: "clean" });

        const strict = await checker.check(source, { compilerOptions: { exactOptionalPropertyTypes: true } });

        expect(strict.outcome).toBe("failed");
        expect(strict.outcome === "failed" ? strict.diagnostics : "").toContain("TS2375");
    }, 60_000);

    slowTest("a front-end check lets a page import voltis/client and refuses voltis/http at the import, naming the stub file", async () =>
    {
        const checker = new GeneratedStubTypeChecker();

        const allowed = await checker.checkFrontEnd({
            "shared/resources/client.ts": "import { VoltisClient } from 'voltis/client';\nexport const client = new VoltisClient();\n",
        });
        const refused = await checker.checkFrontEnd({
            "shared/resources/page.ts": "import { HttpStatus } from 'voltis/http';\nexport const status = HttpStatus.OK;\n",
        });

        expect(allowed).toEqual({ outcome: "clean" });
        expect(refused.outcome).toBe("failed");
        expect(refused.outcome === "failed" ? refused.diagnostics : "").toContain("TS2306");
        expect(refused.outcome === "failed" ? refused.diagnostics : "").toContain("voltis-server-code-cannot-be-imported-by-browser-code.d.ts");
    }, 60_000);

    slowTest("a front-end check leaves the framework's node_modules in place when its project is removed", async () =>
    {
        await new GeneratedStubTypeChecker().checkFrontEnd({ "shared/resources/empty.ts": "export {};\n" });

        expect(existsSync(FRAMEWORK_NODE_MODULES)).toBe(true);
    }, 60_000);
});
