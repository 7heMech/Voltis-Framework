// Public entry point for the Voltis validation module — userland imports
// every validation primitive from `voltis/validation`. Everything
// re-exported here is part of the supported public API; nothing missing
// from this list should be reached for via deep imports into
// `#voltis/modules/Validation/...`.
//
// Deliberately NOT re-exported here:
//  - Framework plumbing: `ValidationFrameworkModule`, `RuleRunner`, the
//    global rule-resolver / rule-registry accessors, the `Internal/`
//    directory (`canonicalKey`, `StringPatterns`). Exporting these
//    would lock the framework into supporting them as stable userland
//    surface.
//  - Result-factory helpers (`success`, `failure` from `ValidationResult`).
//    Validation results are produced by the framework via `validateWithoutThrow(...)`,
//    never constructed by userland.
//  - Shape-testers like `isFieldReference`. Userland that needs to
//    discriminate uses `instanceof FieldReference` instead — narrower
//    public surface, same expressiveness.
//  - The internal helper signatures `DateTimeComparer<T>` and
//    `DateTimeParser<T>` from `Validation/Types/`. These describe the
//    function shapes the rule infrastructure passes between field
//    classes and `DateTimeAfterRule`/`...BetweenRule` — they are not
//    part of any public API and userland never constructs them.
//    The two *public* datetime types — `DateTimeComparand<T>` and
//    `DateTimeBetweenOptions` — are re-exported below alongside the
//    field classes that take them.

// The `v` namespace — primary userland entry point
export { v } from "#voltis/modules/Validation/Helpers/v";

// Form Request base class
export { RequestValidation } from "#voltis/modules/Validation/Request/RequestValidation";

// Fluent data-shaping helper returned by `RequestValidation.normalise(rawData)`.
// Exported so userland can type variables / helper functions in terms of the
// builder (`function withDefaults(builder: DataNormaliser): DataNormaliser`).
export { DataNormaliser } from "#voltis/modules/Validation/Normalisation/DataNormaliser";

// Result types — what userland sees from `validateWithoutThrow(...)`
export { ErrorBag } from "#voltis/modules/Validation/ErrorBag";
export type { NestedErrors } from "#voltis/modules/Validation/ErrorBag";

// Channel-agnostic exception thrown by `v.validate(...)` and
// `RequestValidation.validateAgainst(...)`. Lives in the Validation
// module (not Http) so non-HTTP channels — CLI commands, queued jobs
// — can use the validator without dragging in HTTP semantics. The
// HTTP layer translates this exception into a 422 response via the
// framework's default exception handler chain.
export { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
export type {
    ValidationResult,
    ValidationSuccess,
    ValidationFailureResult,
} from "#voltis/modules/Validation/ValidationResult";

// Type-inference helpers — payload side. `InferValidation` is the
// channel-agnostic form (any ValidationDefinition subclass, including
// the console channel's CommandValidation); `InferRequest` is its
// HTTP-named alias.
export type {
    InferSchema,
    InferSchemaOutput,
    InferRequest,
    InferValidation,
    InferFieldOutput,
} from "#voltis/modules/Validation/Types/InferSchema";

// A compile-time check, opt in, that a type written by hand for the
// browser, such as the input a page's form sends, names the fields a
// request validates, each with a type the request accepts.
export type { InputMatchesRequest } from "#voltis/modules/Validation/Types/InputMatchesRequest";

// Type-inference helpers — error side (typed access to ErrorBag paths
// for end-to-end TS validation, useful for frontend consumers and
// cross-side type-sharing)
export type {
    InferErrors,
    InferRequestErrors,
    SchemaErrorPath,
} from "#voltis/modules/Validation/Types/InferErrors";

// Field & schema base classes — exported so userland can extend them when
// building custom field types
export { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
export type { FieldValidationOutcome, NamedRuleResolver } from "#voltis/modules/Validation/FieldValidator";
export { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
export type { SchemaShape } from "#voltis/modules/Validation/SchemaValidator";

// Concrete field types — typically obtained via the `v` namespace, but
// re-exported here so userland can name them in type annotations and
// helper signatures
export { StringField } from "#voltis/modules/Validation/Fields/StringField";
export type { StringFieldOptions } from "#voltis/modules/Validation/Fields/StringField";
export { NumberField } from "#voltis/modules/Validation/Fields/NumberField";
export { BooleanField } from "#voltis/modules/Validation/Fields/BooleanField";
export { ArrayField } from "#voltis/modules/Validation/Fields/ArrayField";
export { EnumField } from "#voltis/modules/Validation/Fields/EnumField";
export { InstantField } from "#voltis/modules/Validation/Fields/InstantField";
export type { InstantFieldOptions } from "#voltis/modules/Validation/Fields/InstantField";
export { LocalDateField } from "#voltis/modules/Validation/Fields/LocalDateField";
export type { LocalDateFieldOptions } from "#voltis/modules/Validation/Fields/LocalDateField";
export { LocalTimeField } from "#voltis/modules/Validation/Fields/LocalTimeField";
export type { LocalTimeFieldOptions } from "#voltis/modules/Validation/Fields/LocalTimeField";
export { LocalDateTimeField } from "#voltis/modules/Validation/Fields/LocalDateTimeField";
export type { LocalDateTimeFieldOptions } from "#voltis/modules/Validation/Fields/LocalDateTimeField";
export { ZonedDateTimeField } from "#voltis/modules/Validation/Fields/ZonedDateTimeField";
export type { ZonedDateTimeFieldOptions } from "#voltis/modules/Validation/Fields/ZonedDateTimeField";
export { DurationField } from "#voltis/modules/Validation/Fields/DurationField";
export type { DurationFieldOptions } from "#voltis/modules/Validation/Fields/DurationField";

// Shared datetime-field parameter types. Both appear in the public
// signatures of `.after()` / `.before()` / `.afterOrEqual()` /
// `.beforeOrEqual()` / `.between()` across every datetime field, so
// userland helpers that wrap those calls — `function bound(value:
// DateTimeComparand<LocalDate>) { ... }` or
// `function intervalOptions(): DateTimeBetweenOptions { ... }` — need
// them in scope. The four-file group in `Validation/Types/` also
// includes `DateTimeComparer` and `DateTimeParser`, which stay
// internal because they only describe how the framework passes
// comparers/parsers around between field classes and rules.
export type { DateTimeComparand } from "#voltis/modules/Validation/Types/DateTimeComparand";
export type { DateTimeBetweenOptions } from "#voltis/modules/Validation/Types/DateTimeBetweenOptions";
export { PasswordField } from "#voltis/modules/Validation/Fields/PasswordField";
export { FileField } from "#voltis/modules/Validation/Fields/FileField";
export type { UploadedFile } from "#voltis/modules/Validation/Fields/FileField";
export { PhoneField } from "#voltis/modules/Validation/Fields/PhoneField";

// Field references for cross-field comparisons — userland uses
// `instanceof FieldReference` to discriminate when needed
export { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";

// Conditional and refinement types — exported so userland can type
// helpers around `.when()` and `.refine()`
export type { WhenSpec } from "#voltis/modules/Validation/Conditional/FieldCondition";
export type { SchemaRefinement } from "#voltis/modules/Validation/Refinement/SchemaRefinement";

// Rule contract — for userland custom rule classes
export type { ValidationRule, RuleResult, RuleOutcome } from "#voltis/modules/Validation/Contracts/ValidationRule";
export type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";

// Rule registry — the singleton itself is resolved via DI; the class is
// exported so userland service providers can declare it as a constructor
// parameter type
export { RuleRegistry } from "#voltis/modules/Validation/Registry/RuleRegistry";
export type { RuleClass } from "#voltis/modules/Validation/Registry/RuleRegistry";
export { RuleLifetimeMismatchError } from "#voltis/modules/Validation/Registry/Errors/RuleLifetimeMismatchError";

// Per-field option types — exported for userland helpers that build
// `.email(options)` calls programmatically
export type { EmailOptions } from "#voltis/modules/Validation/Rules/StringRules";
export type { DeepEqualOptions } from "#voltis/modules/Validation/Rules/ComparisonRules";
export type { UniqueRuleOptions } from "#voltis/modules/Validation/Types/UniqueRuleOptions";
export type { ExistsRuleOptions } from "#voltis/modules/Validation/Types/ExistsRuleOptions";

// String length-counting unit — supplied per-rule as the second
// argument to `StringField.min/.max/.size` and `PasswordField.min`.
// Userland can pass either the const member (`LengthUnit.Graphemes`)
// or a string literal (`'graphemes'`); both are accepted via the
// derived union type.
export { LengthUnit } from "#voltis/modules/Validation/LengthUnit";
export type { LengthRuleOptions } from "#voltis/modules/Validation/LengthUnit";
