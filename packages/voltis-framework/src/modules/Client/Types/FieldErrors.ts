import type { FieldErrorPath } from "./FieldErrorPath";

/**
 * The messages a failed validation gave, by field: what the server's
 * `422` answer holds under `errors`.
 *
 * Its keys are the paths the input the request sent can be reported
 * under (`FieldErrorPath`), nested ones included, so `fields.title` and
 * `fields['attendees.0.email']` are known to the editor and the
 * compiler, and a path the input does not have fails to compile. A
 * field with no message is absent.
 */
export type FieldErrors<InputType> = {
    readonly [FieldPath in FieldErrorPath<InputType>]?: readonly string[];
};
