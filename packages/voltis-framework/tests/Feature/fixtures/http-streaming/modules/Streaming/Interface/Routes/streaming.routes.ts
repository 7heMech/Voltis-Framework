import type { Router } from "@voltis/modules/Http/main";
import { StreamingController } from "../Controllers/StreamingController";

// Routes exercised by the streaming feature suites. Each maps to a
// StreamingController action so requests flow through the real
// controller-resolution path and the assembled streaming surface.
export function registerStreamingRoutes(router: Router): void
{
    // GET /stream/chunks — four paced plain-text chunks, clean completion.
    router.get("/stream/chunks", StreamingController.chunks);

    // GET /stream/abort-watch?key=K — long-running stream recording signal aborts.
    router.get("/stream/abort-watch", StreamingController.watchAbort);

    // GET|HEAD /stream/head-probe?key=K — streaming route for the HEAD-discard proof.
    router.get("/stream/head-probe", StreamingController.headProbe);

    // GET /stream/probe?key=K — JSON snapshot of the probe record for a key.
    router.get("/stream/probe", StreamingController.probe);

    // GET /buffered — ordinary JSON response on the same app.
    router.get("/buffered", StreamingController.buffered);

    // GET /sse/multiline — deterministic SSE frames, heartbeats disabled.
    router.get("/sse/multiline", StreamingController.sseMultiline);

    // GET /sse/quiet-heartbeat — quiet SSE producer on the CONFIG heartbeat interval.
    router.get("/sse/quiet-heartbeat", StreamingController.sseQuietHeartbeat);

    // GET /sse/resume?key=K — Last-Event-ID reconnect resume.
    router.get("/sse/resume", StreamingController.sseResume);

    // GET /sse/idle — 11 s silent stream for the idle-timeout survival proof.
    router.get("/sse/idle", StreamingController.sseIdle);
}
