// Composed over `queue-live-app` as `config/session.ts`.
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { SessionConfigShape } from "@voltis/modules/Session/Config/SessionConfig";

/**
 * Sessions on, in the app's own database, with a lock short enough for a
 * case to wait on.
 */
export const sessionConfig: SessionConfigShape = {
    enabled: true,
    driver: "database",
    cookie: { name: "user_session" },
    lock: { lease: Duration.ofSeconds(5), wait: Duration.ofSeconds(3) },
};
