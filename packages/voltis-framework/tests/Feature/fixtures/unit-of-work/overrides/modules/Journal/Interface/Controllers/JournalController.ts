// Composed over `minimal-app` as `modules/Journal/Interface/Controllers/JournalController.ts`.
import { Controller, bindController } from "#voltis/modules/Http/main";
import type { Context, HttpResponse } from "#voltis/modules/Http/main";
import { log } from "#voltis/modules/Logging/main";
import { JournalEntryRepository } from "../../Infrastructure/Persistence/JournalEntryRepository";
import { ScopeEndWitness } from "../../Infrastructure/Services/ScopeEndWitness";

// Requests that stage a journal entry and never commit it, each ending
// its request scope another way, for the unit of work's report at the
// scope's end to judge. Each request names itself by its `key` query
// value, which the witness record its scope's end logs carries.
export class JournalControllerDefinition extends Controller
{
    // How long a handler or producer waits for its client to leave: long
    // past any case, so a wait nothing ends fails its case loud instead
    // of holding the runner.
    private static readonly CLIENT_WAIT_LIMIT_MS: number = 5_000;

    public constructor(private readonly entries: JournalEntryRepository)
    {
        super();
    }

    // POST /journal/staged: stages an entry titled as the JSON body says,
    // and answers normally.
    public async stage(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly title: string }>();

        this.stageEntry(context, submission.title);

        return context.response.json({ staged: true });
    }

    // POST /journal/staged-then-throw: stages an entry, then throws.
    public stageThenThrow(context: Context): HttpResponse
    {
        this.stageEntry(context, "Abandoned by a throw");

        throw new Error("The journal handler failed after staging its entry.");
    }

    // GET /journal/staged-stream: stages an entry, then streams a first
    // chunk and waits for the client to leave.
    public stageThenStream(context: Context): HttpResponse
    {
        this.stageEntry(context, "Streamed");

        return context.response.stream(async (stream) =>
        {
            await stream.write("staged\n");
            await JournalControllerDefinition.untilAbortedOrLimit(stream.signal);
        }, { contentType: "text/plain" });
    }

    // GET /journal/staged-events: stages an entry, then opens an event
    // stream that only a shutdown or the client's leaving ends.
    public stageThenEventStream(context: Context): HttpResponse
    {
        this.stageEntry(context, "Evented");

        return context.response.eventStream(async (stream) =>
        {
            await stream.send({ staged: true }, { event: "staged" });
            await JournalControllerDefinition.untilAbortedOrLimit(stream.signal);
            stream.close();
        }, { heartbeatIntervalMs: 0 });
    }

    // POST /journal/staged-outliving-client: stages an entry, waits until
    // its client has left, then answers as if the client were still there.
    public async stageThenOutliveClient(context: Context): Promise<HttpResponse>
    {
        const key = this.stageEntry(context, "Outlived its client");

        log().channel("Witness").info("The handler is waiting for its client to leave.", { key: key });
        await JournalControllerDefinition.untilAbortedOrLimit(context.request.signal);

        return context.response.json({ staged: true });
    }

    private stageEntry(context: Context, title: string): string
    {
        const key = context.request.query.get("key");

        if (typeof key !== "string" || key === "")
        {
            throw new Error("Each journal request names itself with a `key` query value.");
        }

        this.entries.stage(this.entries.make({ title: title }));
        ScopeEndWitness.watch(key);

        return key;
    }

    private static untilAbortedOrLimit(signal: AbortSignal): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            if (signal.aborted)
            {
                resolve();
                return;
            }

            const limitTimer = setTimeout(resolve, JournalControllerDefinition.CLIENT_WAIT_LIMIT_MS);

            signal.addEventListener("abort", () =>
            {
                clearTimeout(limitTimer);
                resolve();
            }, { once: true });
        });
    }
}

export const JournalController = bindController(JournalControllerDefinition);
