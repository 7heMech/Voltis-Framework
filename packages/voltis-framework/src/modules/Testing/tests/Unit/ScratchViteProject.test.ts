import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { ScratchViteProject } from "#voltis/modules/Testing/Internal/View/ScratchViteProject";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";

/**
 * The asset and Vite suites run a real Vite through this project. A
 * project that built without the `voltis()` plugin, or left a
 * development server or its hot file behind, would let those suites pass
 * on a build the framework never shapes. Vite's start-up is real time,
 * so every case is slow-gated.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const ENTRY = "shared/resources/main.ts";

describe("ScratchViteProject", () =>
{
    afterEach(async () =>
    {
        await ScratchViteProject.removeAll();
    });

    slowTest("a build runs through the plugin: the manifest is written where the server reads it, naming the entry", async () =>
    {
        const project = ScratchViteProject.create({ files: { [ENTRY]: "console.log('main');\n" }, entries: [ENTRY] });

        expect(await project.build()).toEqual({ outcome: "built" });

        const manifest = JSON.parse(readFileSync(project.paths.manifestFile, "utf-8")) as Record<string, { isEntry?: boolean }>;

        expect(manifest[ENTRY]?.isEntry).toBe(true);
    }, 30_000);

    slowTest("builtFilesHolding() names the built files that hold a text, and none for a text no file holds", async () =>
    {
        const project = ScratchViteProject.create({ files: { [ENTRY]: "console.log('scratch-marker');\n" }, entries: [ENTRY] });

        expect(project.builtFilesHolding("scratch-marker")).toEqual([]);
        expect(await project.build()).toEqual({ outcome: "built" });

        const holding = project.builtFilesHolding("scratch-marker");

        expect(holding.length).toBe(1);
        expect(holding[0]).toMatch(/^assets\/main-[\w-]+\.js$/u);
        expect(project.builtFilesHolding("a text no file holds")).toEqual([]);
    }, 30_000);

    slowTest("a build the plugin refuses ends as failed, holding the plugin's own error", async () =>
    {
        const project = ScratchViteProject.create({
            files: { [ENTRY]: "import { HttpStatus } from 'voltis/http';\nconsole.log(HttpStatus);\n" },
            entries: [ENTRY],
        });

        const outcome = await project.build();

        expect(outcome.outcome).toBe("failed");
        expect(outcome.outcome === "failed" ? outcome.error.message : "").toContain(ServerImportInBrowserCodeError.displayName);
    }, 30_000);

    slowTest("a development server writes the hot file with its own port, and removeAll() closes it and removes the project", async () =>
    {
        const project = ScratchViteProject.create({ files: { [ENTRY]: "console.log('main');\n" }, entries: [ENTRY] });
        const developmentServer = await project.startDevelopmentServer();
        const address = developmentServer.httpServer?.address();
        const port = typeof address === "object" && address !== null ? address.port : null;

        expect(readFileSync(project.paths.hotFile, "utf-8")).toBe(`http://localhost:${port}`);

        await ScratchViteProject.removeAll();

        expect(existsSync(project.root)).toBe(false);
    }, 30_000);
});
