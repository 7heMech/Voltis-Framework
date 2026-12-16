// This fixture signs nobody in; it just needs `auth.pages` present so
// `AuthFrameworkModule.register()` passes. Re-exporting the shared default
// keeps the file at the path the framework's config loader expects without
// duplicating the content across every fixture that hits the same boot
// path.
export { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
