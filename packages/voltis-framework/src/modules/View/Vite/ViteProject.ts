import { existsSync } from "node:fs";
import { dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";

/**
 * An application's front end as the console commands see it: whether
 * the application has one, and the command lines that build it and
 * that run its development server.
 *
 * An application has a front end when its root holds a Vite config
 * file. One without is a server-rendered or API application, and every
 * command that would run Vite skips that step for it.
 *
 * It reads the disk and nothing else, so it works for a command that
 * runs without a booted application.
 */
export class ViteProject
{
    public static readonly displayName: string = "ViteProject";

    // The names Vite itself looks for in a project's root, in the order
    // it looks for them.
    private static readonly CONFIG_FILE_NAMES: readonly string[] = [
        "vite.config.js",
        "vite.config.mjs",
        "vite.config.ts",
        "vite.config.cjs",
        "vite.config.mts",
        "vite.config.cts",
    ];

    /**
     * How a command's message ends when the application has a Vite
     * config file and no `vite` to run it with, after the message has
     * named the config file.
     */
    public static readonly NOT_INSTALLED_ADVICE: string =
        "but `vite` is not installed. Add it to the application's development dependencies and install them.";

    /** The name Vite's package is installed under, in a `node_modules` folder. */
    private static readonly PACKAGE_NAME: string = "vite";

    /** Vite's command-line script, from the folder its package is installed in. */
    private static readonly COMMAND_LINE_SCRIPT: string = "bin/vite.js";

    private readonly applicationRoot: string;
    private readonly configFilePath: string;

    private constructor(applicationRoot: string, configFilePath: string)
    {
        this.applicationRoot = applicationRoot;
        this.configFilePath = configFilePath;
    }

    /**
     * The front end of the application at `applicationRoot`, or `null`
     * when its root holds no Vite config file and so it has none.
     */
    public static at(applicationRoot: string): ViteProject | null
    {
        const configFileName = ViteProject.CONFIG_FILE_NAMES.find(
            (candidateName) => existsSync(joinPath(applicationRoot, candidateName))
        );

        return configFileName === undefined
            ? null
            : new ViteProject(applicationRoot, joinPath(applicationRoot, configFileName));
    }

    /** The absolute path of the application's Vite config file. */
    public get configFile(): string
    {
        return this.configFilePath;
    }

    /**
     * The command line that builds the front end, to run from the
     * application's root, or `null` when `vite` is not installed where
     * the application can import it.
     *
     * It runs Vite's own script with the Bun that is running this
     * process, and never through a package runner, which would download
     * a Vite of its own choosing when the application has none. Vite
     * minifies a build unless told otherwise, so only the unminified
     * build passes an option.
     */
    public buildCommandLine(options: { readonly minify: boolean }): readonly string[] | null
    {
        const commandLineScript = this.locateCommandLineScript();

        if (commandLineScript === null)
        {
            return null;
        }

        return options.minify
            ? [process.execPath, commandLineScript, "build"]
            : [process.execPath, commandLineScript, "build", "--minify", "false"];
    }

    /**
     * The command line that runs the front end's development server, to
     * run from the application's root, or `null` when `vite` is not
     * installed where the application can import it. It is found and
     * run as the build is.
     *
     * Vite clears the terminal as its server starts. The `dev` command
     * runs it in the terminal the Voltis server also writes to, so it is
     * told not to. A `port` is passed as Vite's `--port`, which wins over
     * the config file's `server.port`; with `null` the config decides.
     */
    public developmentCommandLine(port: number | null): readonly string[] | null
    {
        const commandLineScript = this.locateCommandLineScript();

        if (commandLineScript === null)
        {
            return null;
        }

        const commandLine = [process.execPath, commandLineScript, "--clearScreen", "false"];

        return port === null ? commandLine : [...commandLine, "--port", String(port)];
    }

    /**
     * The absolute path of the installed Vite's command-line script,
     * or `null` when the package is not installed.
     *
     * The package is looked for as an import from the application's
     * root finds it: in that folder's `node_modules`, then in the
     * `node_modules` of each folder above it, where a workspace hoists
     * its packages, and the nearest one wins. A `node_modules/vite`
     * folder with no `package.json` is not the package, and is passed
     * over. It is never asked of Bun's resolver: for an application with
     * no `node_modules` folder in its root or any folder above it, that
     * resolver falls back to auto-install, which finds the package in
     * Bun's global cache, or downloads a version of its own choosing.
     */
    private locateCommandLineScript(): string | null
    {
        let searchedFolder = resolvePath(this.applicationRoot);

        while (true)
        {
            const packageFolder = joinPath(searchedFolder, "node_modules", ViteProject.PACKAGE_NAME);

            if (existsSync(joinPath(packageFolder, "package.json")))
            {
                const commandLineScript = joinPath(packageFolder, ViteProject.COMMAND_LINE_SCRIPT);

                return existsSync(commandLineScript) ? commandLineScript : null;
            }

            const parentFolder = dirnamePath(searchedFolder);

            // The file system's root is its own parent.
            if (parentFolder === searchedFolder)
            {
                return null;
            }

            searchedFolder = parentFolder;
        }
    }
}
