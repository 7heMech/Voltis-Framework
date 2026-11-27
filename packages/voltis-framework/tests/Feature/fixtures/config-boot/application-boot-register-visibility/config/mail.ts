// This fixture sends no mail; it just needs the `mail.*` keys present so
// `MailFrameworkModule.register()` passes. Re-exporting the shared default
// keeps the file at the path the framework's config loader expects without
// duplicating the content across every fixture that hits the same boot
// path.
export { mailConfig } from "@voltis/modules/Testing/Internal/Mail/MailFixtureDefaults";
