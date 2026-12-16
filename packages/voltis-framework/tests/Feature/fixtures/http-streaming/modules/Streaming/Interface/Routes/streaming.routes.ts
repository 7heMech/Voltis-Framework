import type { Router } from "#voltis/modules/Http/main";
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

    // GET /stream/fails-before-first-chunk — a producer that throws before writing.
    router.get("/stream/fails-before-first-chunk", StreamingController.failBeforeFirstChunk);

    // GET /stream/probe?key=K — JSON snapshot of the probe record for a key.
    router.get("/stream/probe", StreamingController.probe);

    // GET /buffered — ordinary JSON response on the same app.
    router.get("/buffered", StreamingController.buffered);

    // POST /stream/upload?key=K[&pauseMs=N] — streamed request-body
    // consumption recording chunk sizes, bytesRead, and completion;
    // `pauseMs` makes the reader pause after every chunk.
    router.post("/stream/upload", StreamingController.upload);

    // POST /stream/upload-capped?key=K — the same consumption behind an
    // 8 KiB route cap, deliberately far below the fixture's 16 MiB global
    // so the framework's negotiated 413 owns the rejection (never Bun's
    // terse transport one).
    router.post("/stream/upload-capped", StreamingController.upload).maxBodySize(8 * 1024);

    // POST /stream/upload-unconsumed — opens bodyStream(), never reads it,
    // and responds with an ordinary buffered body.
    router.post("/stream/upload-unconsumed", StreamingController.uploadUnconsumed);

    // GET /sse/multiline — deterministic SSE frames, heartbeats disabled.
    router.get("/sse/multiline", StreamingController.sseMultiline);

    // GET /sse/quiet-heartbeat — quiet SSE producer on the CONFIG heartbeat interval.
    router.get("/sse/quiet-heartbeat", StreamingController.sseQuietHeartbeat);

    // GET /sse/resume?key=K — Last-Event-ID reconnect resume.
    router.get("/sse/resume", StreamingController.sseResume);

    // GET /sse/idle — 40 s silent stream for the idle-timeout survival proof.
    router.get("/sse/idle", StreamingController.sseIdle);
}
