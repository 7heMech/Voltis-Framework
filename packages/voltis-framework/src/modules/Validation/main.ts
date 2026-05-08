// Public entry point — userland imports validation primitives via
// `voltis/validation`. Internals (ValidationFrameworkModule, RuleRunner,
// ValidationFailure) intentionally stay unexported.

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
export type { FieldValidationOutcome } from "@voltis/modules/Validation/FieldValidator";
export { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
export type { SchemaShape } from "@voltis/modules/Validation/SchemaValidator";
export { StringField } from "@voltis/modules/Validation/Fields/StringField";

// Rule contract — for userland custom rule classes
export type { ValidationRule, RuleResult } from "@voltis/modules/Validation/Contracts/ValidationRule";
export type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

// Rule registry — the singleton itself is resolved via DI; the class is
// exported so userland service providers can declare it as a constructor
// parameter type
export { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";
export type { RuleFactory } from "@voltis/modules/Validation/Registry/RuleRegistry";
