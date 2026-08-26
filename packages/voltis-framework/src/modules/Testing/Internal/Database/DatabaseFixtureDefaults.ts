import { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * Canonical `database.*` config payload for framework test fixtures.
 *
 * `DatabaseFrameworkModule.register()` requires the `database.*`
 * keys to be present in the global config tree — any fixture that
 * drives `Application.boot()` end-to-end must therefore ship a
 * `config/database.ts` file. Fixtures do not exercise database
 * behaviour; they just need the keys present so the boot check
 * passes, which is exactly what the explicit no-database state
 * declares: `default: null`, no connections, boot check off. No
 * socket is ever opened by this payload.
 *
 * Re-export this from each fixture's `config/database.ts`:
 *
 * ```ts
 * export { databaseConfig } from "@voltis/modules/Testing/Internal/Database/DatabaseFixtureDefaults";
 * ```
 *
 * Fixtures that genuinely need a real connection (the database test
 * suites themselves) should write their own `config/database.ts`
 * instead of importing this one.
 */
export const databaseConfig: DatabaseConfigShape = {
    default: null,
    bootCheck: BootCheckMode.Off,
    connections: {},
};
