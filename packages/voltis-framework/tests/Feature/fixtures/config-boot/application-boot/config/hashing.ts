// This fixture doesn't exercise hashing behaviour; it just needs the
// `hashing.*` keys present so `HashingFrameworkModule.register()` passes.
// Re-exporting the shared default keeps the file at the path the
// framework's config loader expects without duplicating the content
// across every fixture that hits the same boot path.
export { hashingConfig } from "@voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";
