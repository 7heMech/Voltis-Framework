import packageDefinition from "../../../../package.json" with { type: "json" };

import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import type { BoxLine } from "@voltis/modules/Console/Io/BoxRenderer";
import { ShutdownConsoleReporter } from "@voltis/modules/Console/Rendering/ShutdownConsoleReporter";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis serve` — the canonical way to start the HTTP
 * server. The application is already booted by the time any
 * application-tier command runs, so this command only adds `run()`
 * (bind the socket, register the SIGINT/SIGTERM → graceful-shutdown
 * handlers) and renders the startup box.
 *
 * `handle()` deliberately never resolves: the server lives in the
 * event loop and `Application.run()`'s signal handlers own process
 * termination. That keeps `process.exit(await app.handleCommand(...))`
 * in entry files safe for every command shape — one-shot commands
 * resolve and exit; serve keeps the process alive.
 */
export class ServeCommand extends Command
{
    public static override readonly displayName: string = "ServeCommand";

    public static readonly signature = defineSignature("serve")
        .flag("detached", {
            description: "Run as the detached background child of 'server:start' — terminal output is suppressed.",
        });

    public static readonly description = "Boot the application and start the HTTP server.";

    // handle() deliberately never settles — the process lives inside this
    // invocation until a shutdown signal exits it. No request scope is
    // opened for it: each HTTP request the server dispatches gets its own
    // frame from HttpKernel, and a command-level scope here would stay
    // active (store undisposed) for the whole process.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof ServeCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("serve needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        // The operator watches shutdown in this terminal: attach the
        // console progress reporter before the signal handlers (registered
        // by run()) can ever start a sequence. A detached child keeps the
        // reporter too — its lines land in the capture file, a useful
        // record of how the instance shut down.
        application.onShutdownProgress(new ShutdownConsoleReporter(this.io));

        application.run();

        // The startup box is operator décor; a detached child's stdout is
        // a capture file, and `server:start` renders its own checklist in
        // the terminal that matters.
        if (input.option("detached") === false)
        {
            this.renderStartupBox(
                application.serverUrl,
                application.config<string>("app.environment") ?? "unknown"
            );
        }

        return new Promise<number>(() => {
            // Intentionally pending forever — Application.run()'s signal
            // handlers perform graceful shutdown and exit the process.
        });
    }

    private renderStartupBox(serverUrl: string, environment: string): void
    {
        const boxLines: BoxLine[] = [
            { label: "Local", value: serverUrl },
            { label: "Env", value: environment },
            { label: "Version", value: `voltis ${packageDefinition.version} · bun ${Bun.version}` },
            "",
            "Press Ctrl+C to stop",
        ];

        this.io.newline();
        this.io.box("Voltis", boxLines);
        this.io.newline();
    }
}
