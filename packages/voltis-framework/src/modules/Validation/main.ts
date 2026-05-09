// Public entry point — userland imports validation primitives via
// `voltis/validation`. Internals (ValidationFrameworkModule, RuleRunner,

// The `v` namespace — primary userland entry point
export { v } from "@voltis/modules/Validation/Helpers/v";

// Form Request base class
export { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";

// Result types and ErrorBag — needed for consuming `validateSafe` results
export { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
export type { NestedErrors } from "@voltis/modules/Validation/ErrorBag";
export { success, failure } from "@voltis/modules/Validation/ValidationResult";
export type {
    ValidationResult,
    ValidationSuccess,
    ValidationFailureResult,
} from "@voltis/modules/Validation/ValidationResult";

// Type-inference helpers
export type {
    InferSchema,
    InferRequest,
    InferFieldOutput,
} from "@voltis/modules/Validation/Types/InferSchema";

// Field & schema base classes — exported so userland can extend them when
// building custom field types
export { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
export type { FieldValidationOutcome, NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";
export { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
export type { SchemaShape } from "@voltis/modules/Validation/SchemaValidator";

// Field types
export { StringField } from "@voltis/modules/Validation/Fields/StringField";
export { NumberField } from "@voltis/modules/Validation/Fields/NumberField";
export { BooleanField } from "@voltis/modules/Validation/Fields/BooleanField";
export { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
export { EnumField } from "@voltis/modules/Validation/Fields/EnumField";
export { DateField } from "@voltis/modules/Validation/Fields/DateField";
export { PasswordField } from "@voltis/modules/Validation/Fields/PasswordField";
export { FileField } from "@voltis/modules/Validation/Fields/FileField";
export type { UploadedFile } from "@voltis/modules/Validation/Fields/FileField";
export { PhoneField } from "@voltis/modules/Validation/Fields/PhoneField";

// Field references for cross-field comparisons
export { FieldReference, isFieldReference } from "@voltis/modules/Validation/Refs/FieldReference";

// Conditional and refinement types — exported so userland can type
// helpers around `.when()` and `.refine()`
export type { WhenSpec } from "@voltis/modules/Validation/Conditional/FieldCondition";
export type { SchemaRefinement } from "@voltis/modules/Validation/Refinement/SchemaRefinement";

// Rule contract — for userland custom rule classes
export type { ValidationRule, RuleResult, RuleOutcome } from "@voltis/modules/Validation/Contracts/ValidationRule";
export type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

// Rule registry — the singleton itself is resolved via DI; the class is
// exported so userland service providers can declare it as a constructor
// parameter type
export { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";
export type { RuleClass } from "@voltis/modules/Validation/Registry/RuleRegistry";

// Email options — re-exported as a type for userland that wants to
// build helpers around `.email(...)`
export type { EmailOptions } from "@voltis/modules/Validation/Rules/StringRules";
