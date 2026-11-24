import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by the `voltis()` Vite plugin when the address the plugin
 * would give Vite's development server, from the host and the port its
 * config or its command line names, is not one a page can load from:
 * port 0, which asks for any free port, or a port that cannot be part
 * of a URL. The address is written into the hot file, and from there
 * into every page's tags and content security policy, so the plugin
 * refuses it before the development server starts.
 *
 * `address` is the address the plugin built, as text.
 */
export class UnusableDevelopmentServerAddressError extends ViewError
{
    public static override readonly displayName: string = "UnusableDevelopmentServerAddressError";

    public override readonly code = "view-unusable-development-server-address" as const;

    public readonly address: string;

    public constructor(address: string, problem: string, options?: { cause?: unknown })
    {
        super(
            `The Vite development server's address, ${JSON.stringify(address)}, ${problem}. ` +
            "Give it a fixed port with `server.port` in vite.config.ts, or with --port, such as 5173.",
            options
        );
        this.name = "UnusableDevelopmentServerAddressError";
        this.address = address;
    }
}
