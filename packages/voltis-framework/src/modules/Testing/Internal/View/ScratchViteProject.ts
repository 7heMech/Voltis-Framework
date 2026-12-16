import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, relative as relativePath } from "node:path";
import { build, createServer } from "vite";
import type { ViteDevServer } from "vite";
import type { ViteBuildOutcome } from "#voltis/modules/Testing/Internal/View/Types/ViteBuildOutcome";
import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import { voltis } from "#voltis/modules/View/Vite/Helpers/voltis";

/**
 * A small front end in a temp dir, built or served by a real Vite
 * through the `voltis()` plugin, for the tests that need what Vite
 * itself does: the manifest a build writes, the hot file a development
 * server writes, a build refused by the plugin. No Vue is involved: the
 * entries are plain TypeScript files the case writes.
 *
 * Every project made is removed by `removeAll()`, which closes any
 * development server first; a suite calls it in an `afterEach`. A case
 * that uses one is slow-gated: Vite's start-up is real time.
 */
export class ScratchViteProject
{
    public static readonly displayName: string = "ScratchViteProject";

    private static readonly openProjects: Set<ScratchViteProject> = new Set<ScratchViteProject>();

    public readonly root: string;
    public readonly paths: AssetPaths;

    private readonly entries: readonly string[];
    private readonly developmentServers: ViteDevServer[] = [];

    private constructor(root: string, entries: readonly string[])
    {
        this.root = root;
        this.paths = new AssetPaths(root);
        this.entries = entries;
    }

    /**
     * A project holding `files`, each keyed by its path from the
     * project's root, whose build has `entries` as its entries.
     */
    public static create(options: {
        readonly files: Readonly<Record<string, string>>;
        readonly entries: readonly string[];
    }): ScratchViteProject
    {
        const project = new ScratchViteProject(mkdtempSync(joinPath(tmpdir(), "voltis-vite-project-")), options.entries);

        for (const [relativePath, content] of Object.entries(options.files))
        {
            project.writeFile(relativePath, content);
        }

        ScratchViteProject.openProjects.add(project);

        return project;
    }

    /** Closes every development server and removes every project made. */
    public static async removeAll(): Promise<void>
    {
        const projects = [...ScratchViteProject.openProjects];

        ScratchViteProject.openProjects.clear();

        for (const project of projects)
        {
            await project.remove();
        }
    }

    /** Writes, or replaces, one file of the project. */
    public writeFile(relativePath: string, content: string): void
    {
        const filePath = joinPath(this.root, relativePath);

        mkdirSync(dirnamePath(filePath), { recursive: true });
        writeFileSync(filePath, content, "utf-8");
    }

    /** Runs `vite build` through the plugin, and says whether it built or how it failed. */
    public async build(): Promise<ViteBuildOutcome>
    {
        try
        {
            await build({
                root: this.root,
                configFile: false,
                logLevel: "silent",
                plugins: [voltis({ entries: this.entries })],
            });
        }
        catch (buildError)
        {
            return { outcome: "failed", error: buildError instanceof Error ? buildError : new Error(String(buildError)) };
        }

        return { outcome: "built" };
    }

    /**
     * The files a build wrote whose text holds `text`, as paths from the
     * build's folder, or none when the build wrote nothing. A case that
     * keeps a secret out of the build reads this rather than trusting a
     * failed build to have written nothing.
     */
    public builtFilesHolding(text: string): string[]
    {
        const buildFolder = joinPath(this.root, AssetPaths.BUILD_FOLDER);

        if (existsSync(buildFolder) === false)
        {
            return [];
        }

        const builtFiles = readdirSync(buildFolder, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => relativePath(buildFolder, joinPath(entry.parentPath, entry.name)));

        return builtFiles.filter((builtFile) => readFileSync(joinPath(buildFolder, builtFile), "utf-8").includes(text)).sort();
    }

    /**
     * Starts Vite's development server through the plugin, on a port
     * free when it is chosen, and resolves once it is listening. The
     * plugin needs a port it can name, so the port is chosen here and
     * not left to the operating system.
     */
    public async startDevelopmentServer(): Promise<ViteDevServer>
    {
        const developmentServer = await createServer({
            root: this.root,
            configFile: false,
            logLevel: "silent",
            server: { port: await ScratchViteProject.freePort() },
            plugins: [voltis({ entries: this.entries })],
        });

        this.developmentServers.push(developmentServer);
        await developmentServer.listen();

        return developmentServer;
    }

    private async remove(): Promise<void>
    {
        for (const developmentServer of this.developmentServers.splice(0))
        {
            await developmentServer.close();
        }

        rmSync(this.root, { recursive: true, force: true });
    }

    private static async freePort(): Promise<number>
    {
        const portProbe = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: function (): Response
            {
                return new Response(null, { status: 404 });
            },
        });
        const port = portProbe.port;

        await portProbe.stop(true);

        if (port === undefined)
        {
            throw new Error("A port probe for the Vite development server was given no port.");
        }

        return port;
    }
}
