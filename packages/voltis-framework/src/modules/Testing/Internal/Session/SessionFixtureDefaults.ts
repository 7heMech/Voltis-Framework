import type { SessionConfigShape } from "@voltis/modules/Session/Config/SessionConfig";

/**
 * Canonical `session.*` config payload for framework test fixtures.
 *
 * `SessionFrameworkModule.register()` requires `session.driver` and
 * `session.cookie.name` to be present in the global config tree, so any
 * fixture that drives `Application.boot()` end-to-end must ship a
 * `config/session.ts` file. Most fixtures keep no sessions and declare no
 * database connection, so sessions are off here: they just need the keys
 * present so the boot check passes.
 *
 * Re-export this from each fixture's `config/session.ts`:
 *
 * ```ts
 * export { sessionConfig } from "@voltis/modules/Testing/Internal/Session/SessionFixtureDefaults";
 * ```
 *
 * A fixture that genuinely needs sessions writes its own
 * `config/session.ts` instead of importing this one.
 */
export const sessionConfig: SessionConfigShape = {
    enabled: false,
    driver: "database",
    cookie: {
        name: "user_session",
    },
};
