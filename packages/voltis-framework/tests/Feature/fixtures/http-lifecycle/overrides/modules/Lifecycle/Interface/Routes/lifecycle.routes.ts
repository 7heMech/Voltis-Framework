// Composed over `minimal-app` as `modules/Lifecycle/Interface/Routes/lifecycle.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";
import { LifecycleController } from "../Controllers/LifecycleController";
import { Scope } from "../Facades/Scope";

// Routes exercised by the HTTP lifecycle feature suite. Each maps to a
// LifecycleController action so the request flows through the real
// controller-resolution and request-scoped DI path, not a plain closure.
export function registerLifecycleRoutes(router: Router): void
{
    // POST /echo — reads the JSON body and returns it unchanged.
    router.post("/echo", LifecycleController.echo);

    // GET /resource — a fixed, non-empty JSON body. Also reachable via HEAD,
    // where the kernel must strip the body but keep status and headers.
    router.get("/resource", LifecycleController.resource);

    // GET /whoami — the proxy-aware client IP, scheme, host and port,
    // resolved from the real socket and any trusted forwarded headers.
    router.get("/whoami", LifecycleController.whoami);

    // GET /scope-token — a token from a request-scoped service, so two
    // requests yield two distinct tokens.
    router.get("/scope-token", LifecycleController.scopeToken);

    // GET /facade-token — two reads through the request-scoped Scope facade
    // around an optional ?delay=<ms> pause, so overlapping requests can
    // interleave mid-request. Deliberately a plain closure: nothing threads
    // the per-request store here — the facade reaches it ambiently through
    // the request scope.
    router.get("/facade-token", async (context) => {
        const delayMilliseconds = Number(context.request.query.get("delay") ?? "0");

        const firstToken = (await Scope.current()).token();
        await new Promise<void>((resolve) => setTimeout(resolve, delayMilliseconds));
        const secondToken = (await Scope.current()).token();

        return context.response.json({ firstToken: firstToken, secondToken: secondToken });
    });

    // GET /facade-stream — a server-sent event stream whose producer reads
    // the request-scoped Scope facade twice around a pause. The producer
    // only starts once the client consumes — after the handler has already
    // returned — so both reads exercise the stream's live request scope
    // over the real transport.
    router.get("/facade-stream", (context) => {
        return context.response.eventStream(async (stream) => {
            const openingToken = (await Scope.current()).token();
            await stream.send({ token: openingToken }, { event: "opening" });

            await new Promise<void>((resolve) => setTimeout(resolve, 20));

            const closingToken = (await Scope.current()).token();
            await stream.send({ token: closingToken }, { event: "closing" });
        }, { heartbeatIntervalMs: 0 });
    });

    // GET /deliberate-status — a deliberate non-200 status over the wire.
    router.get("/deliberate-status", LifecycleController.deliberateStatus);
}
