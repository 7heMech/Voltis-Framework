/**
 * Every path a failed validation can report messages under, read from
 * the type of the input the page sent: a field by its name (`title`), a
 * field of a nested object by its path (`address.postcode`), a list by
 * its name and each of its items by its index (`attendees`,
 * `attendees.0`, `attendees.0.email`), and `""`, where a check of the
 * whole input reports. These are the paths the server's validation
 * reports, so a page that reads a path its input does not have fails to
 * compile.
 *
 * Where the input's type does not say what lies below a field, any path
 * below that field is allowed: below a field typed `unknown` or `any`,
 * below an object with an index signature (`Record<string, string>`),
 * and below ten levels of nesting, where each list and each object
 * counts as one level: a type that refers to itself, such as a tree,
 * stops being followed there, and still compiles. An input type that
 * names none of its fields, such as the `Record<string, unknown>` a call
 * with no input type has, allows every path.
 *
 * A field that holds a function is left out, since JSON does not carry
 * it. A `Date`'s members are all functions, so a `Date` is one value
 * with nothing below it, as JSON carries it as its text.
 */
export type FieldErrorPath<InputType> =
    unknown extends InputType
        ? string
        : "" | InputPaths<InputType>;

/** How many levels of nesting are followed before any deeper path is allowed. */
type FollowedLevels = 10;

/** The levels left one level deeper, by the levels left now: `LevelsLeftBelow[3]` is `2`. */
type LevelsLeftBelow = [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/**
 * The paths of an input's fields, read from each member of a union
 * input in turn, so each member's fields are found. An input sent as a
 * list allows every path, since its items have no field names.
 */
type InputPaths<InputType> =
    InputType extends readonly unknown[]
        ? string
        : InputType extends object
            ? FieldPaths<InputType, "", FollowedLevels>
            : never;

/**
 * The paths of an object's fields and of everything below them.
 * `Prefix` is the object's own path with its closing dot, and is empty
 * for the input itself.
 */
type FieldPaths<FieldObject, Prefix extends string, LevelsLeft extends number> = {
    [FieldName in keyof FieldObject & (string | number)]-?:
        HoldsFunction<FieldObject[FieldName]> extends true
            ? never
            : `${Prefix}${FieldName}` | PathsBelow<FieldObject[FieldName], `${Prefix}${FieldName}`, LevelsLeft>
}[keyof FieldObject & (string | number)];

/**
 * The paths below one field's own path: every path when the field's
 * type does not say what it holds, and otherwise the paths of each
 * list and object it can hold, with `null` and `undefined` left out.
 */
type PathsBelow<FieldValue, FieldPath extends string, LevelsLeft extends number> =
    unknown extends FieldValue
        ? `${FieldPath}.${string}`
        : NestedPaths<Exclude<FieldValue, null | undefined>, FieldPath, LevelsLeft>;

/**
 * The paths inside a value a field holds, read from each member of a
 * union in turn: a list's items by their index and what is below them,
 * an object's fields, and nothing below a single value such as text or
 * a number. A list or an object below the last followed level allows
 * every path below it.
 */
type NestedPaths<PresentValue, FieldPath extends string, LevelsLeft extends number> =
    PresentValue extends readonly (infer ItemValue)[]
        ? LevelsLeft extends 0
            ? `${FieldPath}.${string}`
            : `${FieldPath}.${number}` | PathsBelow<ItemValue, `${FieldPath}.${number}`, LevelsLeftBelow[LevelsLeft]>
        : PresentValue extends object
            ? LevelsLeft extends 0
                ? `${FieldPath}.${string}`
                : FieldPaths<PresentValue, `${FieldPath}.`, LevelsLeftBelow[LevelsLeft]>
            : never;

/**
 * Whether a field holds a function, which JSON does not carry. A field
 * typed `unknown` or `any`, or one that holds only `null` or
 * `undefined`, does not.
 */
type HoldsFunction<FieldValue> =
    unknown extends FieldValue
        ? false
        : [Exclude<FieldValue, null | undefined>] extends [never]
            ? false
            : [Exclude<FieldValue, null | undefined>] extends [(...parameters: never[]) => unknown]
                ? true
                : false;
