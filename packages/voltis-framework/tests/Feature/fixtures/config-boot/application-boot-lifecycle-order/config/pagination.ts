// This fixture doesn't page anything; it just needs the `pagination.*`
// keys present so `PaginationFrameworkModule.register()` passes.
// Re-exporting the shared default keeps the file at the path the
// framework's config loader expects without duplicating the content
// across every fixture that hits the same boot path.
export { paginationConfig } from "@voltis/modules/Testing/Internal/Pagination/PaginationFixtureDefaults";
