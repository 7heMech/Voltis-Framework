import { FieldValidator, type FieldValueViolation } from "#voltis/modules/Validation/FieldValidator";
import { ColumnValueRule, ExistsRule, UniqueRule } from "#voltis/modules/Validation/Rules/DatabaseRules";
import { DatabaseRowProbe } from "#voltis/modules/Validation/Internal/DatabaseRowProbe";
import { StringLengthCeiling } from "#voltis/modules/Validation/Internal/StringLengthCeiling";
import type { AcceptsFieldOutput } from "#voltis/modules/Validation/Types/AcceptsFieldOutput";
import type { DatabaseCheckTarget } from "#voltis/modules/Validation/Types/DatabaseCheckTarget";
import type { ExistsRuleOptions } from "#voltis/modules/Validation/Types/ExistsRuleOptions";
import type { LengthRuleOptions } from "#voltis/modules/Validation/LengthUnit";
import type { StringCheckColumn } from "#voltis/modules/Validation/Types/StringCheckColumn";
import type { UniqueRuleOptions } from "#voltis/modules/Validation/Types/UniqueRuleOptions";
import {
    AlphaDashRule,
    AlphaNumericRule,
    AlphaRule,
    ContainsRule,
    EmailRule,
    type EmailOptions,
    EndsWithRule,
    InRule,
    IpRule,
    Ipv4Rule,
    Ipv6Rule,
    JsonRule,
    LowercaseRule,
    MacAddressRule,
    MatchesRule,
    MaxLengthRule,
    MinLengthRule,
    NotInRule,
    NotRegexRule,
    RegexRule,
    SizeRule,
    SlugRule,
    StartsWithRule,
    UlidRule,
    UppercaseRule,
    UrlRule,
    UuidRule,
} from "#voltis/modules/Validation/Rules/StringRules";

/**
 * Options for `v.string()`.
 */
export type StringFieldOptions = {
    /**
     * The most UTF-8 bytes the value may take, checked after the type
     * check and before any rule. It takes the place of the framework's
     * `validation.maxStringLength` ceiling, which counts characters, for
     * this field. A whole number, at least 1.
     */
    readonly maxBytes?: number;

    /**
     * Whether the value may hold a NUL character (U+0000), which the
     * field refuses by default, before any rule, since PostgreSQL stores
     * none in text or in a JSON document. Set it for a field whose value
     * never reaches the database as text.
     */
    readonly allowNulCharacter?: boolean;
};

/**
 * Chainable string field validator. Inherits the universal chain
 * (`required/optional/nullable/default/bail/when/message/rule/equalTo/
 * notEqualTo/custom`) from `FieldValidator` and adds string-specific
 * rules: length, character-class, format, and network-format checks.
 *
 * Before any rule runs, the value is held to a size ceiling: the
 * `maxBytes` option when it is set, or else the framework's
 * `validation.maxStringLength`, raised by a higher `.max(n)` or
 * `.size(n)` (see `StringLengthCeiling`). Then a value holding a NUL
 * character is refused, unless the field was built with
 * `allowNulCharacter`: PostgreSQL stores no NUL in text, so such a
 * value would otherwise pass every rule and fail at the database.
 */
export class StringField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
    // The `maxBytes` option, or `null` when the field was built without one.
    private readonly maxBytes: number | null;

    // The `allowNulCharacter` option: whether a NUL character passes.
    private readonly allowsNulCharacter: boolean;

    // The `n` of the last `.max(n)` or `.size(n)`, or `null` when neither was called.
    private declaredMaximumLength: number | null = null;

    public constructor(options: StringFieldOptions = {})
    {
        super();
        this.maxBytes = StringField.readMaxBytes(options);
        this.allowsNulCharacter = options.allowNulCharacter === true;
    }

    public required(): StringField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as StringField<false, IsNullable>;
    }

    public optional(): StringField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as StringField<true, IsNullable>;
    }

    public nullable(): StringField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as StringField<IsOptional, true>;
    }

    public nullish(): StringField<true, true>
    {
        this.markNullish();
        return this as unknown as StringField<true, true>;
    }

    public default(value: string): StringField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as StringField<false, IsNullable>;
    }

    /**
     * Minimum string length.
     *
     * The optional second argument picks the counting unit — see
     * `LengthUnit` for the four available units and when each is
     * the right choice. Default is `CodePoints` (one emoji counts
     * as 1, matches `mb_strlen` and utf8mb4 DB character columns).
     *
     * ```ts
     * v.string().min(5);                                         // code points (default)
     * v.string().min(5,  { lengthUnit: LengthUnit.Graphemes });  // user-perceived chars
     * v.string().min(64, { lengthUnit: LengthUnit.Bytes });      // UTF-8 byte budget
     * ```
     */
    public min(minimum: number, options?: LengthRuleOptions): this
    {
        this.pushRule(new MinLengthRule(minimum, options?.lengthUnit));
        return this;
    }

    /**
     * Maximum string length. See `.min(...)` for the unit options.
     */
    public max(maximum: number, options?: LengthRuleOptions): this
    {
        this.pushRule(new MaxLengthRule(maximum, options?.lengthUnit));
        this.declaredMaximumLength = maximum;
        return this;
    }

    /**
     * Exact string length. See `.min(...)` for the unit options.
     */
    public size(exact: number, options?: LengthRuleOptions): this
    {
        this.pushRule(new SizeRule(exact, options?.lengthUnit));
        this.declaredMaximumLength = exact;
        return this;
    }

    public email(options: EmailOptions = {}): this
    {
        this.pushRule(new EmailRule(options));
        return this;
    }

    public matches(pattern: RegExp, fallbackMessage?: string): this
    {
        this.pushRule(new MatchesRule(pattern, fallbackMessage ?? "Format is invalid."));
        return this;
    }

    public regex(pattern: RegExp, fallbackMessage?: string): this
    {
        this.pushRule(new RegexRule(pattern, fallbackMessage ?? "Format is invalid."));
        return this;
    }

    public notRegex(pattern: RegExp): this
    {
        this.pushRule(new NotRegexRule(pattern));
        return this;
    }

    public alpha(): this
    {
        this.pushRule(new AlphaRule());
        return this;
    }

    public alphaNumeric(): this
    {
        this.pushRule(new AlphaNumericRule());
        return this;
    }

    public alphaDash(): this
    {
        this.pushRule(new AlphaDashRule());
        return this;
    }

    public lowercase(): this
    {
        this.pushRule(new LowercaseRule());
        return this;
    }

    public uppercase(): this
    {
        this.pushRule(new UppercaseRule());
        return this;
    }

    public startsWith(prefix: string): this
    {
        this.pushRule(new StartsWithRule(prefix));
        return this;
    }

    public endsWith(suffix: string): this
    {
        this.pushRule(new EndsWithRule(suffix));
        return this;
    }

    public contains(needle: string): this
    {
        this.pushRule(new ContainsRule(needle));
        return this;
    }

    public in(allowed: readonly string[]): this
    {
        this.pushRule(new InRule(allowed));
        return this;
    }

    public notIn(disallowed: readonly string[]): this
    {
        this.pushRule(new NotInRule(disallowed));
        return this;
    }

    public ulid(): this
    {
        this.pushRule(new UlidRule());
        return this;
    }

    public uuid(): this
    {
        this.pushRule(new UuidRule());
        return this;
    }

    public url(): this
    {
        this.pushRule(new UrlRule());
        return this;
    }

    public ip(): this
    {
        this.pushRule(new IpRule());
        return this;
    }

    public ipv4(): this
    {
        this.pushRule(new Ipv4Rule());
        return this;
    }

    public ipv6(): this
    {
        this.pushRule(new Ipv6Rule());
        return this;
    }

    public macAddress(): this
    {
        this.pushRule(new MacAddressRule());
        return this;
    }

    public json(): this
    {
        this.pushRule(new JsonRule());
        return this;
    }

    public slug(): this
    {
        this.pushRule(new SlugRule());
        return this;
    }

    /**
     * The value must not already be in `column` — a text column, or a
     * plain `bigint()`, of a declared table. One query on the write side
     * of the table's connection; `ignore` excludes the row being updated
     * by its primary key, and `where` scopes the check to the table's own
     * rows. A pre-check only: the table's unique constraint is what stops
     * a duplicate insert. Put `.bail()` first and this rule last, so an
     * invalid value never costs a query; a column or option the rule
     * cannot check throws `QueryBuildError` here, when the chain is built.
     */
    public unique<Column extends StringCheckColumn>(
        column: Column & AcceptsFieldOutput<Column, string>,
        options: UniqueRuleOptions<Column["$table"]> = {}
    ): this
    {
        const target = DatabaseRowProbe.resolveTarget("unique", "string", column, options.ignore, options.where);

        this.pushValueCheck(target);
        this.pushRule(new UniqueRule(target));
        return this;
    }

    /**
     * The value must be in `column` — a text column, or a plain
     * `bigint()`, of a declared table. One query on the write side of the
     * table's connection; `where` scopes the check to the table's own
     * rows. Put `.bail()` first and this rule last, so an invalid value
     * never costs a query; a column or option the rule cannot check
     * throws `QueryBuildError` here, when the chain is built.
     */
    public exists<Column extends StringCheckColumn>(
        column: Column & AcceptsFieldOutput<Column, string>,
        options: ExistsRuleOptions<Column["$table"]> = {}
    ): this
    {
        const target = DatabaseRowProbe.resolveTarget("exists", "string", column, undefined, options.where);

        this.pushValueCheck(target);
        this.pushRule(new ExistsRule(target));
        return this;
    }

    /**
     * Pushes the field's one value check, or replaces the one an
     * earlier database rule pushed with a check that also covers
     * `target`'s column — see `ColumnValueRule`.
     */
    private pushValueCheck(target: DatabaseCheckTarget): void
    {
        for (const [entryIndex, entry] of this.validationRules.entries())
        {
            if (entry.rule instanceof ColumnValueRule)
            {
                this.validationRules[entryIndex] = { ...entry, rule: entry.rule.covering(target) };
                return;
            }
        }

        this.pushRule(new ColumnValueRule([target]));
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "The :attribute field must be a string.";
        }

        return null;
    }

    protected override findSizeViolation(value: string): FieldValueViolation | null
    {
        return StringLengthCeiling.findViolation(value, {
            maxBytes: this.maxBytes,
            declaredMaximumLength: this.declaredMaximumLength,
        });
    }

    protected override findContentViolation(value: string): FieldValueViolation | null
    {
        if (this.allowsNulCharacter || value.includes("\u0000") === false)
        {
            return null;
        }

        return {
            messageKey: "nulCharacter",
            fallbackMessage: "The :attribute field must not contain a NUL character.",
        };
    }

    protected override cloneEmpty(): StringField<IsOptional, IsNullable>
    {
        return new StringField<IsOptional, IsNullable>({
            ...(this.maxBytes === null ? {} : { maxBytes: this.maxBytes }),
            allowNulCharacter: this.allowsNulCharacter,
        });
    }

    /**
     * Carries the declared `.max(n)` or `.size(n)` onto a `.when(...)`
     * clone, so the clone is held to the same ceiling as this field.
     * The `maxBytes` and `allowNulCharacter` options are carried by
     * `cloneEmpty()`.
     */
    protected override copyBaseStateInto(target: FieldValidator<string, IsOptional, IsNullable>): void
    {
        super.copyBaseStateInto(target);

        if (target instanceof StringField)
        {
            target.declaredMaximumLength = this.declaredMaximumLength;
        }
    }

    private static readMaxBytes(options: StringFieldOptions): number | null
    {
        if (options.maxBytes === undefined)
        {
            return null;
        }

        if (Number.isSafeInteger(options.maxBytes) === false || options.maxBytes < 1)
        {
            throw new Error(
                `v.string() received an invalid maxBytes (${String(options.maxBytes)}): it must be a whole number of bytes, at least 1.`
            );
        }

        return options.maxBytes;
    }
}
