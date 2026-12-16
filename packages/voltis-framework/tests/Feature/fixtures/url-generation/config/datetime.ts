// Re-exports the canonical fixture datetime config so the `datetime.*` keys are
// present for DateTimeFrameworkModule.boot(); this fixture does not exercise
// datetime behaviour directly.
export { datetimeConfig } from "#voltis/modules/Testing/Internal/DateTime/DateTimeFixtureDefaults";
