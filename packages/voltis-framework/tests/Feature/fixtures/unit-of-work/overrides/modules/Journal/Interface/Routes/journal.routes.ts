// Composed over `minimal-app` as `modules/Journal/Interface/Routes/journal.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";
import { JournalController } from "../Controllers/JournalController";

// The routes the unit-of-work feature suite drives, each to a
// JournalController action that stages an entry and never commits it.
export function registerJournalRoutes(router: Router): void
{
    router.post("/journal/staged", JournalController.stage);
    router.post("/journal/staged-then-throw", JournalController.stageThenThrow);
    router.get("/journal/staged-stream", JournalController.stageThenStream);
    router.get("/journal/staged-events", JournalController.stageThenEventStream);
    router.post("/journal/staged-outliving-client", JournalController.stageThenOutliveClient);
}
