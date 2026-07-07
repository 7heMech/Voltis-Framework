import type {
    ParsedArgumentValue,
    ParsedArgumentValues,
} from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import type { AnyCommandSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { CommandValidation } from "@voltis/modules/Console/Validation/CommandValidation";
import type { InferValidation } from "@voltis/modules/Validation/Types/InferSchema";

export type InputOptions<SignatureType extends AnyCommandSignature> = {
    readonly signature: SignatureType;
    readonly values: ParsedArgumentValues;
};

/**
 * The typed view over a command's parsed argv, injected into
 * `handle()` — the console sibling of the HTTP layer's request object.
 *
 * Typing rides on the signature's phantom shape parameters:
 * `Input<typeof SendEmails.signature>` gives `argument()` / `option()`
 * returns their exact per-field types (string, `readonly string[]`,
 * boolean, optionality included) with no casts at the call site. The
 * casts inside these accessors are the one sanctioned bridge between
 * the runtime record and the phantom types — the parser has already
 * shaped every value to its declared kind.
 */
export class Input<SignatureType extends AnyCommandSignature = AnyCommandSignature>
{
    public static readonly displayName: string = "Input";

    private readonly signature: SignatureType;
    private readonly values: ParsedArgumentValues;

    // Backing state for validate()'s per-class memoisation.
    private memoisedValidationClass: (new () => CommandValidation) | null = null;
    private memoisedValidationRun: Promise<unknown> | null = null;

    public constructor(options: InputOptions<SignatureType>)
    {
        this.signature = options.signature;
        this.values = options.values;
    }

    public argument<Name extends keyof SignatureType["argumentsShape"] & string>(
        name: Name
    ): SignatureType["argumentsShape"][Name]
    {
        return this.values[name] as SignatureType["argumentsShape"][Name];
    }

    public option<Name extends keyof SignatureType["optionsShape"] & string>(
        name: Name
    ): SignatureType["optionsShape"][Name]
    {
        return this.values[name] as SignatureType["optionsShape"][Name];
    }

    public arguments(): Readonly<SignatureType["argumentsShape"]>
    {
        const collected: Record<string, ParsedArgumentValue> = {};

        for (const argumentDefinition of this.signature.argumentDefinitions)
        {
            collected[argumentDefinition.name] = this.values[argumentDefinition.name];
        }

        return collected as Readonly<SignatureType["argumentsShape"]>;
    }

    public options(): Readonly<SignatureType["optionsShape"]>
    {
        const collected: Record<string, ParsedArgumentValue> = {};

        for (const optionDefinition of this.signature.optionDefinitions)
        {
            collected[optionDefinition.name] = this.values[optionDefinition.name];
        }

        return collected as Readonly<SignatureType["optionsShape"]>;
    }

    /** Every parsed value, flat — the raw feed for `CommandValidation`. */
    public raw(): ParsedArgumentValues
    {
        return this.values;
    }

    /**
     * Validate the parsed input through a `CommandValidation` class and
     * return the typed, coerced payload — the console mirror of
     * `context.request.validate(SomeRequest)`:
     *
     * ```ts
     * const data = await input.validate(SendEmailsValidation);
     * // typed from the validation schema — no casts, no duplicated types
     * ```
     *
     * Memoised per validation class: when a command declares
     * `static validation = ...` (auto-run before `handle()`), an
     * explicit `input.validate(...)` of the same class inside the
     * handler reuses the same run. A failure throws
     * `ValidationException` (styled field errors, exit code 2).
     */
    public async validate<ValidationType extends CommandValidation>(
        validationClass: new () => ValidationType
    ): Promise<InferValidation<ValidationType>>
    {
        if (this.memoisedValidationClass === validationClass && this.memoisedValidationRun !== null)
        {
            return this.memoisedValidationRun as Promise<InferValidation<ValidationType>>;
        }

        const validationRun = new validationClass().validateParsedInput(this.values);

        this.memoisedValidationClass = validationClass;
        this.memoisedValidationRun = validationRun;

        return validationRun;
    }
}
