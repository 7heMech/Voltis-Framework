import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { ScratchViteProject } from "#voltis/modules/Testing/Internal/View/ScratchViteProject";
import { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { PageAssetLinks } from "#voltis/modules/View/Assets/PageAssetLinks";

/**
 * The plugin through a real Vite. The import check must run ahead of
 * Vite's own resolving, which would otherwise resolve, or quietly stub,
 * an import and never ask the plugin; a file a new URL() names, a
 * worker's imports, and a file Vite writes into the build by a way the
 * plugin is never asked about must fail the build too, with nothing of
 * the file written; the manifest a real build writes
 * must be one the server reads, so a Vite upgrade that changes its
 * shape fails here; and a real development server's hot file must be
 * written as it listens and removed as it closes. Every case runs a
 * real Vite, so every case is slow-gated, as `ScratchViteProject` asks.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const ENTRY = "shared/resources/main.ts";
const LAZY_PAGE = "shared/resources/LazyPage.ts";
const SHARED_CHUNK = "shared/resources/format.ts";

/** What a failed build's error says, with the guard's own message somewhere in it. */
async function failureOfBuildingEntryThatImports(importedPath: string): Promise<string>
{
    const project = ScratchViteProject.create({
        files: { [ENTRY]: `import * as imported from ${JSON.stringify(importedPath)};\nconsole.log(imported);\n` },
        entries: [ENTRY],
    });
    const outcome = await project.build();

    if (outcome.outcome !== "failed")
    {
        throw new Error(`The build of an entry importing ${importedPath} was expected to fail.`);
    }

    return outcome.error.message;
}

describe("the voltis() plugin through a real Vite", () =>
{
    afterEach(async () =>
    {
        await ScratchViteProject.removeAll();
    });

    describe("the browser's code and server code", () =>
    {
        slowTest.each([
            ["a framework path", "voltis/http", "the framework's server code"],
            ["the framework's own source", "#voltis/modules/Http/main", "the framework's own source, which only the framework imports"],
            ["Bun", "bun", "one of Bun's own modules, which no browser has"],
            ["one of Bun's modules", "bun:sqlite", "one of Bun's own modules, which no browser has"],
            ["one of Node's modules, which Vite itself would only stub", "node:path", "one of Node's own modules, which no browser has"],
        ])("a build importing %s fails with the guard's message, so the check ran before Vite's own resolving", async (_label, importedPath, description) =>
        {
            const failure = await failureOfBuildingEntryThatImports(importedPath);

            expect(failure).toContain(`"${ENTRY}" imports ${JSON.stringify(importedPath)}, ${description}.`);
        }, 30_000);

        // An alias reaches the check as the full path Vite turned it into,
        // which the message names from the application's root.
        slowTest.each([
            ["a relative path", "../../config/auth", "../../config/auth", "config/auth.ts", "the app's configuration file \"config/auth.ts\""],
            ["the plugin's own alias, into a module's configuration", "@modules/Calendar/config/calendar", "modules/Calendar/config/calendar", "modules/Calendar/config/calendar.ts", "a module's configuration file \"modules/Calendar/config/calendar.ts\""],
            ["a query that would bring the file's text in", "../../.env?raw", "../../.env?raw", ".env", "the app's environment file \".env\", which holds its secrets"],
        ])("a build whose entry reaches a file only the server reads through %s fails, naming the file, though the file imports nothing", async (_label, importedPath, importedName, serverOnlyFile, description) =>
        {
            // The file imports nothing from the framework, so only where the
            // import lands can refuse it.
            const project = ScratchViteProject.create({
                files: {
                    [ENTRY]: `import * as imported from ${JSON.stringify(importedPath)};\nconsole.log(imported);\n`,
                    [serverOnlyFile]: "export const settings = { secret: 'not for the browser' };\n",
                },
                entries: [ENTRY],
            });
            const outcome = await project.build();

            expect(outcome.outcome).toBe("failed");
            expect(outcome.outcome === "failed" ? outcome.error.message : "").toContain(`"${ENTRY}" imports ${JSON.stringify(importedName)}, ${description}.`);
        }, 30_000);

        slowTest("a server file the browser's code imports is checked too, with its own message", async () =>
        {
            const project = ScratchViteProject.create({
                files: {
                    [ENTRY]: "import { calendarPages } from '../../modules/Calendar/Interface/Routes/calendar.pages';\nconsole.log(calendarPages);\n",
                    "modules/Calendar/Interface/Routes/calendar.pages.ts": "import { HttpStatus } from 'voltis/http';\nexport const calendarPages = { index: '/calendar', status: HttpStatus };\n",
                },
                entries: [ENTRY],
            });
            const outcome = await project.build();

            expect(outcome.outcome).toBe("failed");
            expect(outcome.outcome === "failed" ? outcome.error.message : "").toContain(
                "\"modules/Calendar/Interface/Routes/calendar.pages.ts\", which the browser's code imports, imports \"voltis/http\""
            );
        }, 30_000);
    });

    describe("the ways a file reaches the browser's code without an import of it", () =>
    {
        const SECRET = "APP_KEY=base64:never-in-the-browser";
        const STARTS_WORKER = "new Worker(new URL('./background.worker.ts', import.meta.url), { type: 'module' });\n";
        const WORKER = "shared/resources/background.worker.ts";

        /** Build a project holding `.env` beside `files`, and say how it failed, and which built files, if any, hold the secret. */
        async function buildWithSecret(files: Readonly<Record<string, string>>): Promise<{ readonly failure: string; readonly leakedInto: string[] }>
        {
            const project = ScratchViteProject.create({ files: { ".env": `${SECRET}\n`, ...files }, entries: [ENTRY] });
            const outcome = await project.build();
            const encodedSecret = Buffer.from(`${SECRET}\n`).toString("base64");

            return {
                failure: outcome.outcome === "failed" ? outcome.error.message : "",
                leakedInto: [...project.builtFilesHolding(SECRET), ...project.builtFilesHolding(encodedSecret)],
            };
        }

        // Vite resolves a new URL() itself, without asking any plugin, and
        // writes a file this small into the script as a data: address.
        slowTest("a new URL() naming the environment file fails the build, and nothing of the file is written", async () =>
        {
            const { failure, leakedInto } = await buildWithSecret({
                [ENTRY]: "console.log(new URL('../../.env', import.meta.url).href);\n",
            });

            expect(failure).toContain(`"${ENTRY}" imports "../../.env", the app's environment file ".env", which holds its secrets.`);
            expect(leakedInto).toEqual([]);
        }, 30_000);

        // Vite bundles a worker apart from the page, with only the plugins
        // worker.plugins names.
        slowTest("a worker reading the environment file fails the build, and nothing of the file is written", async () =>
        {
            const { failure, leakedInto } = await buildWithSecret({
                [ENTRY]: STARTS_WORKER,
                [WORKER]: "import secrets from '../../.env?raw';\nconsole.log(secrets);\n",
            });

            expect(failure).toContain(`"${WORKER}" imports "../../.env?raw", the app's environment file ".env", which holds its secrets.`);
            expect(leakedInto).toEqual([]);
        }, 30_000);

        slowTest("a worker importing a shared server file that imports the configuration fails the build, naming the server file", async () =>
        {
            const { failure } = await buildWithSecret({
                [ENTRY]: STARTS_WORKER,
                [WORKER]: "import { connectionName } from '../connection';\nconsole.log(connectionName);\n",
                "shared/connection.ts": "import { databaseConfig } from '../config/database';\nexport const connectionName = databaseConfig.default;\n",
                "config/database.ts": "export const databaseConfig = { default: 'primary' };\n",
            });

            expect(failure).toContain(
                "\"shared/connection.ts\", which the browser's code imports, imports \"../config/database\", the app's configuration file \"config/database.ts\"."
            );
        }, 30_000);

        slowTest("a worker importing the framework's server code fails the build", async () =>
        {
            const { failure } = await buildWithSecret({
                [ENTRY]: STARTS_WORKER,
                [WORKER]: "import { HttpStatus } from 'voltis/http';\nconsole.log(HttpStatus);\n",
            });

            expect(failure).toContain(`"${WORKER}" imports "voltis/http", the framework's server code.`);
        }, 30_000);

        slowTest("a worker and a new URL() of the browser's own files build, the worker's script and the image written beside the page's", async () =>
        {
            const project = ScratchViteProject.create({
                files: {
                    [ENTRY]: `${STARTS_WORKER}console.log(new URL('./logo.svg', import.meta.url).href);\n`,
                    [WORKER]: "import { format } from './format';\nconsole.log(format('worker-built'));\n",
                    [SHARED_CHUNK]: "export function format(text: string): string { return `[${text}]`; }\n",
                    "shared/resources/logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'><title>logo-built</title></svg>\n",
                },
                entries: [ENTRY],
            });

            expect(await project.build()).toEqual({ outcome: "built" });
            expect(project.builtFilesHolding("worker-built")).toEqual([expect.stringMatching(/^assets\/background\.worker-[\w-]+\.js$/u)]);
            expect(project.builtFilesHolding("logo-built")).not.toEqual([]);
        }, 30_000);

        // A stylesheet's url() is resolved by Vite's own resolver, which no
        // plugin is asked about; a file this large is written as a file of
        // the build, which the build's last check reads.
        slowTest("a stylesheet's url() naming a large configuration file fails at the build's last check, naming the file and the build file", async () =>
        {
            const { failure, leakedInto } = await buildWithSecret({
                [ENTRY]: "import './main.css';\n",
                "shared/resources/main.css": "body { background: url(../../config/database.ts); }\n",
                "config/database.ts": `export const databaseConfig = '${SECRET}${"x".repeat(8_000)}';\n`,
            });

            expect(failure).toMatch(/The build would write the app's configuration file "config\/database\.ts" into "assets\/database-[\w-]+\.ts"/u);
            expect(leakedInto).toEqual([]);
        }, 30_000);
    });

    describe("a real build's manifest", () =>
    {
        slowTest("is read by the server, and gives the tags for its entry: its stylesheet, the entry, and a preload for a shared chunk, the lazy page never", async () =>
        {
            const project = ScratchViteProject.create({
                files: {
                    [ENTRY]: [
                        "import './main.css';",
                        "import { format } from './format';",
                        "console.log(format('main'));",
                        "void import('./LazyPage');",
                        "",
                    ].join("\n"),
                    "shared/resources/main.css": "body { margin: 0; }\n",
                    [SHARED_CHUNK]: "export function format(text: string): string { return `[${text}]`; }\n",
                    [LAZY_PAGE]: "import { format } from './format';\nconsole.log(format('lazy'));\n",
                    "shared/resources/second.ts": "import { format } from './format';\nconsole.log(format('second'));\n",
                },
                entries: [ENTRY, "shared/resources/second.ts"],
            });

            expect(await project.build()).toEqual({ outcome: "built" });

            const tags = AssetTagRenderer.forApplication({ applicationBasePath: project.root, isDevelopment: false })
                .tagsFor(ENTRY, null, new PageAssetLinks()).html.split("\n");

            expect(tags.length).toBe(3);
            expect(tags[0]).toMatch(/^<link rel="stylesheet" href="\/build\/assets\/main-[\w-]+\.css">$/u);
            expect(tags[1]).toMatch(/^<script type="module" src="\/build\/assets\/main-[\w-]+\.js"><\/script>$/u);
            expect(tags[2]).toMatch(/^<link rel="modulepreload" href="\/build\/assets\/format-[\w-]+\.js">$/u);

            for (const tag of tags)
            {
                const builtFile = /(?:href|src)="\/build\/([^"]+)"/u.exec(tag)?.[1] ?? "";

                expect(existsSync(`${project.root}/public/build/${builtFile}`)).toBe(true);
            }
        }, 30_000);
    });

    describe("a real development server", () =>
    {
        slowTest("writes the hot file with the address it gave Vite as it listens, and the plugin removes it as the server closes", async () =>
        {
            const project = ScratchViteProject.create({ files: { [ENTRY]: "console.log('main');\n" }, entries: [ENTRY] });
            const developmentServer = await project.startDevelopmentServer();

            expect(readFileSync(project.paths.hotFile, "utf-8")).toBe(developmentServer.config.server.origin ?? "");

            await developmentServer.close();

            expect(existsSync(project.paths.hotFile)).toBe(false);
            expect(existsSync(project.root)).toBe(true);
        }, 30_000);

        slowTest("refuses a page whose new URL() names the environment file, as the build does", async () =>
        {
            const project = ScratchViteProject.create({
                files: { ".env": "APP_KEY=base64:never-in-the-browser\n", [ENTRY]: "console.log(new URL('../../.env', import.meta.url).href);\n" },
                entries: [ENTRY],
            });
            const developmentServer = await project.startDevelopmentServer();

            await expect(developmentServer.transformRequest(`/${ENTRY}`)).rejects.toThrow(
                `"${ENTRY}" imports "../../.env", the app's environment file ".env", which holds its secrets.`
            );
        }, 30_000);
    });
});
