import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";

/**
 * Canonical `queue.*` config payload for framework test fixtures.
 *
 * `QueueFrameworkModule.register()` requires `queue.default` and
 * `queue.connections` to be present in the global config tree, so any fixture
 * that drives `Application.boot()` end-to-end must ship a `config/queue.ts`
 * file. Most fixtures queue nothing at all; they just need the keys present so
 * the boot check passes.
 *
 * Re-export this from each fixture's `config/queue.ts`:
 *
 * ```ts
 * export { queueConfig } from "#voltis/modules/Testing/Internal/Queue/QueueFixtureDefaults";
 * ```
 *
 * A fixture that genuinely needs to vary queue config writes its own
 * `config/queue.ts` instead of importing this one.
 */
export const queueConfig: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
    },
};
