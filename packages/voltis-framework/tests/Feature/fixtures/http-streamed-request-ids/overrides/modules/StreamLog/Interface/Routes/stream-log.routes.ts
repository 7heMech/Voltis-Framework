// Composed over `minimal-app` as `modules/StreamLog/Interface/Routes/stream-log.routes.ts`.
import type { Router } from "@voltis/modules/Http/main";
import { log } from "@voltis/modules/Logging/main";

// GET /stream/logged?label=L streams two chunks. Its producer logs a
// record naming the label after the first chunk and after a wait, so the
// record is written long after the handler returned, while the request's
// body is still being sent.
export function registerStreamLogRoutes(router: Router): void
{
    router.get("/stream/logged", (context) => {
        const label = context.request.query.get("label");

        return context.response.stream(async (stream) => {
            await stream.write("first-");
            await Bun.sleep(20);

            log().channel("StreamLog").info("The producer logged from inside the stream.", { label: typeof label === "string" ? label : "none" });

            await stream.write("second");
        }, { contentType: "text/plain" });
    });
}
