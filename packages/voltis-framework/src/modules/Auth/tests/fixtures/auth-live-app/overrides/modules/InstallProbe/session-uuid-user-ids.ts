// Composed over `queue-live-app` as `config/session.ts`.
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { SessionConfigShape } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";

/**
 * The live fixture's sessions, for a users table with a uuid key: a
 * session keeps its user's id, so `session.userIdType` names the key's
 * type, as the users table's guard requires.
 */
export const sessionConfig: SessionConfigShape = {
    enabled: true,
    driver: "database",
    cookie: { name: "user_session" },
    userIdType: SessionUserIdType.Uuid,
    lock: { lease: Duration.ofSeconds(5), wait: Duration.ofSeconds(3) },
};
