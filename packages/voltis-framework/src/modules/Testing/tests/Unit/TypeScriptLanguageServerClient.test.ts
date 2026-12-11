import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { TypeScriptLanguageServerClient } from "#voltis/modules/Testing/Internal/TypeScript/TypeScriptLanguageServerClient";

/**
 * The tsconfig-layout suite asks the language server which config an
 * editor gives a file. A client that read the wrong reply, or called an
 * inferred project a configured one, would let that suite pass for a
 * layout that hands an editor the wrong settings. Waiting for the
 * server's answers is real time, so those cases are slow-gated. The
 * server is started telling it the client watches the files, so it
 * opens no file watcher of its own: under Bun each costs about ten
 * milliseconds, which made a project holding the framework's source
 * wait half a minute.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

describe("TypeScriptLanguageServerClient", () =>
{
    let projectRoot: string;
    let client: TypeScriptLanguageServerClient | null = null;

    beforeEach(() =>
    {
        projectRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-tsserver-client-")));
        writeFileSync(joinPath(projectRoot, "tsconfig.json"), JSON.stringify({ files: ["listed.ts"] }), "utf-8");
        writeFileSync(joinPath(projectRoot, "listed.ts"), "export const listed = 1;\n", "utf-8");
        writeFileSync(joinPath(projectRoot, "unlisted.ts"), "export const unlisted = 2;\n", "utf-8");
    });

    afterEach(async () =>
    {
        await client?.stop();
        client = null;
        rmSync(projectRoot, { recursive: true, force: true });
    });

    test("the server is started with --canUseWatchEvents, so it opens no file watcher of its own, beside the switch that stops it fetching types", async () =>
    {
        const spawnSpy = spyOn(Bun, "spawn");

        try
        {
            client = TypeScriptLanguageServerClient.start(projectRoot);

            const serverCommand = (spawnSpy.mock.calls[0]?.[0] ?? []) as readonly string[];

            expect(spawnSpy.mock.calls).toHaveLength(1);
            expect(serverCommand.at(1)).toEndWith(joinPath("typescript", "lib", "tsserver.js"));
            expect(serverCommand.slice(2)).toEqual(["--disableAutomaticTypingAcquisition", "--canUseWatchEvents"]);
        }
        finally
        {
            spawnSpy.mockRestore();
        }
    });

    slowTest("a file a tsconfig lists is given that tsconfig, and a file none lists is given none", async () =>
    {
        client = TypeScriptLanguageServerClient.start(projectRoot);

        expect(await client.configFileFor(joinPath(projectRoot, "listed.ts"))).toBe(joinPath(projectRoot, "tsconfig.json"));
        expect(await client.configFileFor(joinPath(projectRoot, "unlisted.ts"))).toBeNull();
    }, 60_000);
});
