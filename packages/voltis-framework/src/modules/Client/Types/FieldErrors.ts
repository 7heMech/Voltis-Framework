/**
 * The messages a failed validation gave, by field: what the server's
 * `422` answer holds under `errors`.
 *
 * The fields of the input the request sent are named, so `fields.title`
 * is known to the editor and the compiler. A field inside a list or a
 * nested object is reported under its path, such as
 * `attendees.0.email`, which is read by that text. A field with no
 * message is absent.
 */
export type FieldErrors<InputType> =
    & { readonly [FieldName in Extract<keyof InputType, string>]?: readonly string[] }
    & { readonly [fieldPath: string]: readonly string[] | undefined };
