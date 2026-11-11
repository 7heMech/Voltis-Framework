// The committed base carries the inert no-database state; every live
// scenario composes its own `config/database.ts` over this file, built
// from the harness's `connectionConfigEntry(...)` so the voltis_test
// coordinates never fork away from the harness's own.
export { databaseConfig } from "@voltis/modules/Testing/Internal/Database/DatabaseFixtureDefaults";
