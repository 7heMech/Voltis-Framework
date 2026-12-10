// Composed over `minimal-app` as `modules/CrashProbe/CrashProbeModule.ts`.
import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/main";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { HandedLaterFileTransport } from "./Infrastructure/Logging/HandedLaterFileTransport";
import { registerCrashProbeRoutes } from "./Interface/Routes/crash-probe.routes";

/**
 * The module whose routes and commands fail in each of the ways no kernel
 * catches, for the uncaught-failure feature tests. Its commands are found
 * by the command scan of `Interface/Commands/`.
 *
 * When the spawning test names a file in `CRASH_PROBE_HANDED_LATER_LOG`,
 * the module also adds a transport that cannot write immediately, which
 * appends to that file whatever the logger hands it later.
 */
export class CrashProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the probe routes are closures, not controllers.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerCrashProbeRoutes(await container.resolve(Router));

        const handedLaterLogPath = config.get<string>("env.CRASH_PROBE_HANDED_LATER_LOG");

        if (handedLaterLogPath !== undefined)
        {
            log().addTransport(new HandedLaterFileTransport(handedLaterLogPath));
        }
    }
}
