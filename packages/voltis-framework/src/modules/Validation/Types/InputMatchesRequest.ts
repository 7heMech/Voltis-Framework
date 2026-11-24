import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
import type { UploadedFile } from "@voltis/modules/Validation/Fields/FileField";
import type { InferRequest } from "@voltis/modules/Validation/Types/InferSchema";
import type { ValidationDefinition } from "@voltis/modules/Validation/ValidationDefinition";

/**
 * A compile-time check that a type written for the browser, the input a
 * page sends, still describes what a request validates. It builds
 * nothing and runs nothing: written once under the request, it fails to
 * compile when the two drift apart.
 *
 *   ```ts
 *   export type CreateEventInputMatchesRequest = InputMatchesRequest<CreateEventInput, CreateEventRequest>;
 *   ```
 *
 * The input type is compared with the request's validated fields as
 * JSON carries them: a date, a time or a duration is its text, and a
 * file, which JSON cannot carry, accepts anything. Every field is
 * compared, nested ones included, and a mismatch fails at the line
 * above with a sentence for each one found, naming the field by its
 * path (`attendees.*.email`):
 *
 * - `<field> is missing from the input type`: the request validates
 *   the field and the input type does not have it.
 * - `<field> is not validated by the request`: the input type has the
 *   field and the request does not validate it.
 * - `<field> has a type the request does not accept`: the input type
 *   gives the field a type that is not the request's, such as a number
 *   for a date, `null` for a field that is not nullable, or a value an
 *   enum does not list. A narrower type, such as some of an enum's
 *   values, is accepted.
 *
 * Whether a field is required is not compared: a field with a default
 * is optional to send, and is present once validated.
 *
 * It is opt in. A request and its input type compile without it.
 */
export type InputMatchesRequest<
    InputType extends InputMismatchReport<InputType, RequestType>,
    RequestType extends ValidationDefinition
> = InputType;

/**
 * `{}`, which every object type satisfies, when the input type matches,
 * and otherwise an object with one property for each mismatch found,
 * named by the sentence that describes it. The input type has none of
 * those properties, so the compiler's message lists them.
 */
type InputMismatchReport<InputType, RequestType extends ValidationDefinition> = {
    readonly [Mismatch in MismatchSentences<InputType, SentFields<RequestType>>]: true;
};

type MismatchSentences<InputType, SentObject> =
    | `${FieldFindings<InputType, SentObject, "", "missing">} is missing from the input type`
    | `${FieldFindings<InputType, SentObject, "", "unvalidated">} is not validated by the request`
    | `${FieldFindings<InputType, SentObject, "", "mistyped">} has a type the request does not accept`;

type FindingKind = "missing" | "unvalidated" | "mistyped";

/** The request's validated fields as JSON carries them. */
type SentFields<RequestType extends ValidationDefinition> =
    AsSentInJson<Exclude<InferRequest<RequestType>, null | undefined>>;

/**
 * A validated value as JSON carries it: a date, a time or a duration is
 * the text it is sent as, a file accepts anything, and an array or an
 * object is read the same way, value by value.
 */
type AsSentInJson<ValidatedValue> =
    ValidatedValue extends Instant | LocalDate | LocalTime | LocalDateTime | ZonedDateTime | Duration ? string
        : ValidatedValue extends UploadedFile ? unknown
            : ValidatedValue extends readonly (infer Item)[] ? readonly AsSentInJson<Item>[]
                : ValidatedValue extends object ? { readonly [Key in keyof ValidatedValue]: AsSentInJson<ValidatedValue[Key]> }
                    : ValidatedValue;

/**
 * The paths of one kind of mismatch between the fields of an object in
 * the input type and the same object as the request validates it.
 * `Prefix` is the path the object sits at, with its closing dot, and is
 * empty for the top level.
 */
type FieldFindings<InputObject, SentObject, Prefix extends string, Kind extends FindingKind> =
    | (Kind extends "missing" ? `${Prefix}${Exclude<keyof SentObject & string, keyof InputObject>}` : never)
    | (Kind extends "unvalidated" ? `${Prefix}${Exclude<keyof InputObject & string, keyof SentObject>}` : never)
    | {
        [Key in keyof InputObject & keyof SentObject & string]-?:
            ValueFindings<InputObject[Key], SentObject[Key], `${Prefix}${Key}`, Kind>
    }[keyof InputObject & keyof SentObject & string];

/**
 * The paths of one kind of mismatch at one value. An array's items and
 * an object's fields are compared in turn, an array's items at the path
 * `<field>.*`; any other value is compared whole, and so is an array or
 * an object the other side does not have at that path.
 */
type ValueFindings<InputValue, SentValue, Path extends string, Kind extends FindingKind> =
    [PresentValue<SentValue>] extends [readonly (infer SentItem)[]]
        ? [PresentValue<InputValue>] extends [readonly (infer InputItem)[]]
            ? NullFinding<InputValue, SentValue, Path, Kind> | ValueFindings<InputItem, SentItem, `${Path}.*`, Kind>
            : WholeValueFinding<InputValue, SentValue, Path, Kind>
        : IsFieldObject<PresentValue<SentValue>> extends true
            ? IsFieldObject<PresentValue<InputValue>> extends true
                ? NullFinding<InputValue, SentValue, Path, Kind>
                    | FieldFindings<PresentValue<InputValue>, PresentValue<SentValue>, `${Path}.`, Kind>
                : WholeValueFinding<InputValue, SentValue, Path, Kind>
            : WholeValueFinding<InputValue, SentValue, Path, Kind>;

/** A value with `null` and `undefined` taken out. */
type PresentValue<Value> = Exclude<Value, null | undefined>;

/** Whether a value is an object of fields: an object that is not an array or a function. */
type IsFieldObject<Value> =
    [Value] extends [readonly unknown[]] ? false
        : [Value] extends [(...parameters: never[]) => unknown] ? false
            : [Value] extends [object] ? true
                : false;

/** `Path`, as a mistyped field, when the input type allows `null` where the request does not. */
type NullFinding<InputValue, SentValue, Path extends string, Kind extends FindingKind> =
    Kind extends "mistyped"
        ? (null extends InputValue ? (null extends SentValue ? never : Path) : never)
        : never;

/**
 * `Path`, as a mistyped field, when the input type's value is not one
 * the request accepts. `undefined` is left out on both sides, since
 * whether a field is required is not compared.
 */
type WholeValueFinding<InputValue, SentValue, Path extends string, Kind extends FindingKind> =
    Kind extends "mistyped"
        ? ([Exclude<InputValue, undefined>] extends [Exclude<SentValue, undefined>] ? never : Path)
        : never;
