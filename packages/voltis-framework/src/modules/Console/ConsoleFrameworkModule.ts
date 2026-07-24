import { config } from "@voltis/modules/Config/Helpers/config";
import { ConsoleConfigMissingError } from "@voltis/modules/Console/Config/ConsoleConfigMissingError";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys the console channel reads. Each is validated eagerly so a
 * missing `config/console.ts` fails boot with a clear
 * {@link ConsoleConfigMissingError} instead of surfacing later as an
 * opaque `undefined` inside the kernel's environment policy.
 */
const REQUIRED_CONSOLE_CONFIG_KEYS: readonly string[] = [
    "console.ansi",
    "console.interactive",
    "console.banner",
];

/**
 * Boot-time contract for the console channel: validates the required
 * `console.*` keys and deliberately nothing else.
 *
 * No container registrations: `ConsoleIo` is per-invocation (created
 * by the kernel, provided to `handle()` by the invoker's framework
 * parameter provider — the exact pattern HTTP's `Context` uses), and
 * the runtime `ConsoleKernel` is built lazily by
 * `Application.handleCommand()`. Crucially, NO command-manifest work
 * happens here — an HTTP boot must never pay any console cost.
 */
export class ConsoleFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "ConsoleFrameworkModule";

    public override register(_container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_CONSOLE_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new ConsoleConfigMissingError(requiredKey);
            }
        }
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}
