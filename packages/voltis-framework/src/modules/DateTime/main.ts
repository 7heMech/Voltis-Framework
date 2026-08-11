// Public entry point for the Voltis DateTime module. Userland
// imports every datetime primitive, error, helper, and type from
// `voltis/datetime`.
//
// Deliberately NOT re-exported here:
//  - `DateTimeFrameworkModule` — framework-internal DI plumbing.
//  - `Internal/*` — `LuxonAdapter`, `IsoParser`, `DefaultZoneResolver`,
//    `DefaultsResolver`, `GlobalClockAccessor`. Exposing these would
//    lock the framework into supporting them as stable userland surface.

// Value types — the six immutable datetime primitives
export { Instant } from "@voltis/modules/DateTime/Instant";
export { LocalDate } from "@voltis/modules/DateTime/LocalDate";
export { LocalTime } from "@voltis/modules/DateTime/LocalTime";
export type { LocalTimeAdditionResult } from "@voltis/modules/DateTime/LocalTime";
export { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
export { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
export { Duration } from "@voltis/modules/DateTime/Duration";
export type { DurationUnit } from "@voltis/modules/DateTime/Duration";

// Clock + backends. The concrete classes are exported so userland
// can construct them directly for tests (`new FrozenClock(instant)`,
// `new OffsetClock(base, offset)`) or subclass for custom backends.
export { Clock } from "@voltis/modules/DateTime/Clock";
export { SystemClock } from "@voltis/modules/DateTime/SystemClock";
export { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
export { OffsetClock } from "@voltis/modules/DateTime/OffsetClock";

// Module-scoped error hierarchy. Catch-all userland handler:
// `{ exceptions: [DateTimeError], handler: ... }` — every subclass
// dispatches via the same prototype chain.
export { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";
export { AmbiguousLocalTimeError } from "@voltis/modules/DateTime/Errors/AmbiguousLocalTimeError";
export { SkippedLocalTimeError } from "@voltis/modules/DateTime/Errors/SkippedLocalTimeError";
export { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
export { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
export { InvalidZoneError } from "@voltis/modules/DateTime/Errors/InvalidZoneError";
export { InvalidFormatError } from "@voltis/modules/DateTime/Errors/InvalidFormatError";
export { FormatInputMismatchError } from "@voltis/modules/DateTime/Errors/FormatInputMismatchError";
export { InvalidDurationError } from "@voltis/modules/DateTime/Errors/InvalidDurationError";
export { DefaultZoneMissingError } from "@voltis/modules/DateTime/Errors/DefaultZoneMissingError";
export { DateTimeConfigMissingError } from "@voltis/modules/DateTime/Errors/DateTimeConfigMissingError";
export { UnsupportedDurationUnitError } from "@voltis/modules/DateTime/Errors/UnsupportedDurationUnitError";

// Ergonomic helpers — function-shaped wrappers around the static
// Clock facade for callers that prefer free-function imports.
export { now } from "@voltis/modules/DateTime/Helpers/now";
export { today } from "@voltis/modules/DateTime/Helpers/today";
export { clock } from "@voltis/modules/DateTime/Helpers/clock";

// Public types — the small surface of constants and option bags that
// userland needs to name in type annotations.
export type { DisambiguationPolicy } from "@voltis/modules/DateTime/Types/DisambiguationPolicy";
export { HumanRelativeStyle, HumanRelativeUnit } from "@voltis/modules/DateTime/Types/HumanRelativeOptions";
export type { HumanRelativeOptions, LocalDateHumanRelativeOptions } from "@voltis/modules/DateTime/Types/HumanRelativeOptions";
export { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
export type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
export type { DurationFields, DurationFieldsSnapshot } from "@voltis/modules/DateTime/Types/DurationFields";
export { Weekday } from "@voltis/modules/DateTime/Types/Weekday";
export type { ZonedDateTimeOptions } from "@voltis/modules/DateTime/Types/ZonedDateTimeOptions";
