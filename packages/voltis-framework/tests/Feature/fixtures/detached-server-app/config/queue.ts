// This fixture doesn't queue anything; it just needs the `queue.*` keys
// present so `QueueFrameworkModule.register()` passes. Re-exporting the
// shared default keeps the file at the path the framework's config loader
// expects without duplicating the content across every fixture that hits
// the same boot path.
export { queueConfig } from "#voltis/modules/Testing/Internal/Queue/QueueFixtureDefaults";
