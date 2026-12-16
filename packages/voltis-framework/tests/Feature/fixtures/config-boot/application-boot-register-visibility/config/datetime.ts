// This fixture doesn't exercise datetime behaviour; it just needs the
// `datetime.*` keys present so `DateTimeFrameworkModule.boot()` passes.
// Re-exporting the shared default keeps the file at the path the
// framework's config loader expects without duplicating the content
// across every fixture that hits the same boot path.
export { datetimeConfig } from "#voltis/modules/Testing/Internal/DateTime/DateTimeFixtureDefaults";
