// This fixture keeps no sessions; it just needs the `session.*` keys
// present so `SessionFrameworkModule.register()` passes. Re-exporting the
// shared default keeps the file at the path the framework's config loader
// expects without duplicating the content across every fixture that hits
// the same boot path.
export { sessionConfig } from "@voltis/modules/Testing/Internal/Session/SessionFixtureDefaults";
