import { Command } from "#voltis/modules/Console/Command";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { DevelopmentProcessEnvironment } from "#voltis/modules/Console/Development/DevelopmentProcessEnvironment";
import { DevelopmentSupervisor } from "#voltis/modules/Console/Development/DevelopmentSupervisor";
import { TargetPathResolver } from "#voltis/modules/Console/Generators/TargetPathResolver";
import { EntryResolver } from "#voltis/modules/Console/ServerControl/EntryResolver";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ViteProject } from "#voltis/modules/View/Vite/ViteProject";

/**
 * Implements `voltis dev`: run the application for development. It
 * starts the server from `main.ts` and starts it again each time the
 * application's source changes, and for an application with a front end
 * (one whose root holds a Vite config file) it runs the Vite
 * development server beside it and has the open pages reloaded once a
 * restarted server is listening. An application with no front end gets
 * the server and its restarts alone.
 *
 * Bootless tier: it supervises and never boots the application, so it
 * needs neither the config nor the validated env, and still runs when
 * the application's code would not boot, which is when a developer most
 * needs the next change to be picked up. The server it starts boots the
 * application itself.
 *
 * It runs an application from its source. In a directory with no
 * `main.ts`, as on a host that holds only a production bundle, it
 * refuses to start.
 *
 * The server and Vite are started with this process's environment less
 * the values Bun read into it from the application's env files, so each
 * server `dev` starts reads them afresh (`DevelopmentProcessEnvironment`).
 *
 * `--vite-port` gives the Vite development server a port of its own,
 * for a machine where the one the Vite config names, 5173 by default,
 * is taken.
 *
 * Every path it prints is sanitised first: a folder name is text from
 * outside the process, and may hold anything.
 */
export class DevCommand extends Command
{
    public static override readonly displayName: string = "DevCommand";

    public static readonly signature = defineSignature("dev")
        .option("vite-port", {
            description: "The port the Vite development server listens on (default: the one vite.config.ts names, or 5173)",
        });

    /** The highest port a TCP server can listen on. */
    private static readonly HIGHEST_PORT: number = 65_535;

    public static readonly description =
        "Run the application for development: the server, restarted on a change, beside the Vite development server.";

    // The supervisor runs for as long as its process does, and holds no
    // state a request scope would own.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof DevCommand.signature>): Promise<number>
    {
        const basePath = this.context.basePath;
        const vitePort = this.readVitePort(input.option("vite-port"));

        await new TargetPathResolver(basePath).assertVoltisAppRoot();

        const entry = new EntryResolver().resolve(basePath, null, false);

        if (EntryResolver.isRunnableFile(entry.absolutePath) === false)
        {
            this.fail(
                `'${this.io.sanitise(entry.absolutePath)}' is not a file. 'voltis dev' runs the application from its ` +
                "source, so it needs the application's entry file. To run a production bundle, use " +
                "'bun dist/main.compiled.js' or 'bun voltis server:start --dist'."
            );
        }

        const viteCommandLine = this.resolveViteCommandLine(basePath, vitePort);
        const processEnvironment = await new DevelopmentProcessEnvironment({ applicationRoot: basePath }).build();

        return await new DevelopmentSupervisor({
            basePath: basePath,
            entryPath: entry.absolutePath,
            viteCommandLine: viteCommandLine,
            io: this.io,
            processEnvironment: processEnvironment,
        }).run();
    }

    /**
     * The port `--vite-port` names, or `null` when it is not given. A value
     * that is not a whole number from 1 to 65535 is refused before anything
     * is started.
     */
    private readVitePort(rawValue: string | undefined): number | null
    {
        if (rawValue === undefined)
        {
            return null;
        }

        const port = /^[1-9]\d{0,4}$/u.test(rawValue) ? Number(rawValue) : Number.NaN;

        if (Number.isSafeInteger(port) === false || port > DevCommand.HIGHEST_PORT)
        {
            this.fail(
                `--vite-port must be a port, a whole number from 1 to ${DevCommand.HIGHEST_PORT}, ` +
                `got '${this.io.sanitise(rawValue)}'.`,
                Command.INVALID
            );
        }

        return port;
    }

    /**
     * The command line of the Vite development server, or `null` for an
     * application with no front end, with a line saying the server runs
     * alone. An application that has a Vite config file and no `vite`
     * installed fails here, before anything is started. `--vite-port`
     * given to an application with no front end is said to have nothing
     * to apply to.
     */
    private resolveViteCommandLine(basePath: string, vitePort: number | null): readonly string[] | null
    {
        const viteProject = ViteProject.at(basePath);

        if (viteProject === null)
        {
            this.io.comment(
                "No Vite config file (vite.config.ts) in the application's root, so there is no front end to serve: " +
                "the server runs alone."
            );

            if (vitePort !== null)
            {
                this.io.comment("--vite-port is not used: there is no Vite development server to give it to.");
            }

            return null;
        }

        const viteCommandLine = viteProject.developmentCommandLine(vitePort);

        if (viteCommandLine === null)
        {
            this.fail(
                `The application has a Vite config file ('${this.io.sanitise(viteProject.configFile)}'), ` +
                ViteProject.NOT_INSTALLED_ADVICE
            );
        }

        return viteCommandLine;
    }
}
