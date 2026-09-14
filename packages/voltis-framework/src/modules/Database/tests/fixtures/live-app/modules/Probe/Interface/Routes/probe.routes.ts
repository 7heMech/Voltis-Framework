import { app } from "@voltis/modules/System/main";
import { db } from "@voltis/modules/Database/main";
import type { Router } from "@voltis/modules/Http/main";
import { DatabaseProbeCommand } from "../Commands/DatabaseProbeCommand";
import { InvalidCursorError } from "@voltis/modules/Database/main";
import { notes } from "../Schema/notes";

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

    // The query builder over HTTP, on a NAMED route: the statement it
    // sends carries that name in its annotation, which is the whole
    // point of naming it.
    router.get("/database/builder-probe", async (context) => {
        const total = await db().from(notes).count();

        return context.response.json({ total: total });
    }).name("probe.builder");

    // Keyset pagination over HTTP: the cursor a client receives is
    // minted by the booted app's own codec, and the one it sends back
    // is read by it — so a tampered cursor is a 400, never a 500.
    router.get("/database/builder-page", async (context) => {
        const after = context.request.query.get("after");

        try
        {
            const page = await db().from(notes).orderBy(notes.position.asc(), notes.id.asc()).paginate({
                size: 2,
                ...(typeof after === "string" ? { after: after as never } : {}),
            });

            return context.response.json({
                items: page.items.map((item) => item.body),
                nextCursor: page.nextCursor,
                hasNext: page.hasNext,
            });
        }
        catch (pageFailure)
        {
            if (pageFailure instanceof InvalidCursorError)
            {
                return context.response.json({ code: pageFailure.code }, 400);
            }

            throw pageFailure;
        }
    }).name("probe.page");

    // A streamed response whose producer pulls a builder STREAM: the
    // pulls happen after the handler has returned, inside the
    // request's own scope, and the client may disconnect at any point
    // — which is what the leak net has to survive.
    router.get("/database/builder-stream", async (context) => {
        return context.response.stream(async (stream) => {
            for await (const note of db().from(notes).orderBy(notes.position.asc()).stream({ batchSize: 1 }))
            {
                await stream.write(`${note.body}\n`);
                await Bun.sleep(150);
            }
        }, { contentType: "text/plain" });
    }).name("probe.stream");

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
