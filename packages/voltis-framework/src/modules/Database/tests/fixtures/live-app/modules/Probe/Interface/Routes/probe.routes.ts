import { app } from "@voltis/modules/System/main";
import { db } from "@voltis/modules/Database/main";
import type { Router } from "@voltis/modules/Http/main";
import { DatabaseProbeCommand } from "../Commands/DatabaseProbeCommand";

// One route, crossing the two channels: the handler queries the live
// database over HTTP, dispatches the probe command in-process through
// the console kernel, then reports the write pool's counters — so a
// test can assert both channels rode ONE pool of ONE manager.
export function registerProbeRoutes(router: Router): void
{
    router.get("/database/command-roundtrip", async (context) => {
        const routeProbeValue = await db().scalar("select 41 + 1");
        const commandResult = await app().callCommand(DatabaseProbeCommand);

        return context.response.json({
            routeProbeValue: routeProbeValue,
            commandExitCode: commandResult.exitCode,
            writeCreatedTotal: db().stats().write.createdTotal,
        });
    });
}
