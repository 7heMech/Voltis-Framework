import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import type { LengthRuleOptions } from "@voltis/modules/Validation/LengthUnit";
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
} from "@voltis/modules/Validation/Rules/StringRules";

/**
 * Chainable string field validator. Inherits the universal chain
 * (`required/optional/nullable/default/bail/when/message/rule/equalTo/
 * notEqualTo/custom`) from `FieldValidator` and adds string-specific
 * rules: length, character-class, format, and network-format checks.
 */
export class StringField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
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
        return this;
    }

    /**
     * Exact string length. See `.min(...)` for the unit options.
     */
    public size(exact: number, options?: LengthRuleOptions): this
    {
        this.pushRule(new SizeRule(exact, options?.lengthUnit));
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

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "The :attribute field must be a string.";
        }

        return null;
    }

    protected override cloneEmpty(): StringField<IsOptional, IsNullable>
    {
        return new StringField<IsOptional, IsNullable>();
    }
}
