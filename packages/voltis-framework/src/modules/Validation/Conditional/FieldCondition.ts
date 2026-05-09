/**
 * The shape passed to `FieldValidator.when(dependencyField, spec)`.
 *
 * - `is` is either a literal value compared with `===` against the
 *   dependency field's value, or a predicate that takes the dependency
 *   value and returns a boolean.
 * - `then` is invoked with the field validator (a clone of the original)
 *   when the condition is met, and must return the modified field.
 * - `otherwise` is the symmetric branch when the condition is NOT met.
 *   When omitted, the field stays as it was before `.when(...)`.
 */
export type WhenSpec<FieldType, DependencyValue = unknown> = {
    readonly is: DependencyValue | ((value: DependencyValue) => boolean);
    // Method syntax (rather than arrow properties) so TypeScript treats
    // the parameters as bivariant — that's what lets a subclass's
    // `when()` (with `WhenSpec<StringField, ...>`) remain compatible
    // with the base's `when()` shape (`WhenSpec<FieldValidator, ...>`)
    // when the cloneEmpty return type is checked against the base.
    then(field: FieldType): FieldType;
    otherwise?(field: FieldType): FieldType;
};

/**
 * Internal record of one `.when(...)` call captured at chain time. The
 * field stores an array of these and applies them in order at validation
 * time — each clone of the field gets the matching spec applied before
 * the actual rules run.
 */
export type WhenEntry = {
    readonly dependencyPath: string;
    readonly spec: WhenSpec<unknown, unknown>;
};
