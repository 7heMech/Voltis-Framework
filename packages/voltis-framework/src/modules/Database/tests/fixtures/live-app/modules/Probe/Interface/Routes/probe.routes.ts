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

    // A streamed response that LEAKS a manual transaction handle —
    // deliberately unsettled, so the settlement-net tests can prove
    // the framework rolls it back when the STREAM settles, not when
    // this handler returns. The pause between chunks gives a test
    // room to observe the handle still held mid-stream. The
    // dispatching test owns creating `voltis_live_streamed_leak`
    // (`note text`).
    router.get("/database/streamed-leak", async (context) => {
        const leakedTransaction = await db().beginTransaction();
        await leakedTransaction.insert(
            "insert into voltis_live_streamed_leak (note) values ('leaked-mid-stream')"
        );

        return context.response.stream(async (stream) => {
            await stream.write("first-chunk\n");
            await Bun.sleep(250);
            await stream.write("second-chunk\n");
        }, { contentType: "text/plain" });
    });
}
