import dns from "node:dns/promises";

import type { RuleOutcome, RuleResult, ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import { countStringLength } from "#voltis/modules/Validation/Internal/stringLength";
import { StringPatterns } from "#voltis/modules/Validation/Internal/StringPatterns";
import { LengthUnit } from "#voltis/modules/Validation/LengthUnit";

/**
 * Default English messages for the string rules. Templates use the
 * `:placeholder` substitution scheme handled by `formatMessage` in the
 * RuleRunner.
 *
 * Strict patterns (UUID, ULID, slug, MAC, IP, etc.) live as named
 * constants at the bottom of the file so the rule classes stay readable.
 */

export class MinLengthRule implements ValidationRule<string>
{
    public readonly name: string = "min";
    private readonly minimum: number;
    private readonly unit: LengthUnit;

    public constructor(minimum: number, unit: LengthUnit = LengthUnit.CodePoints)
    {
        this.minimum = minimum;
        this.unit = unit;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: this.minimum };
    }

    public validate(value: string): RuleResult
    {
        if (countStringLength(value, this.unit) < this.minimum)
        {
            return "Must be at least :min characters.";
        }

        return true;
    }
}

export class MaxLengthRule implements ValidationRule<string>
{
    public readonly name: string = "max";
    private readonly maximum: number;
    private readonly unit: LengthUnit;

    public constructor(maximum: number, unit: LengthUnit = LengthUnit.CodePoints)
    {
        this.maximum = maximum;
        this.unit = unit;
    }

    public placeholders(): Record<string, unknown>
    {
        return { max: this.maximum };
    }

    public validate(value: string): RuleResult
    {
        if (countStringLength(value, this.unit) > this.maximum)
        {
            return "Must be no more than :max characters.";
        }

        return true;
    }
}

export class SizeRule implements ValidationRule<string>
{
    public readonly name: string = "size";
    private readonly exact: number;
    private readonly unit: LengthUnit;

    public constructor(exact: number, unit: LengthUnit = LengthUnit.CodePoints)
    {
        this.exact = exact;
        this.unit = unit;
    }

    public placeholders(): Record<string, unknown>
    {
        return { size: this.exact };
    }

    public validate(value: string): RuleResult
    {
        if (countStringLength(value, this.unit) !== this.exact)
        {
            return "Must be exactly :size characters.";
        }

        return true;
    }
}

export type EmailOptions = {
    readonly strict?: boolean;
    readonly noWarnings?: boolean;
    readonly dns?: boolean;
    readonly dnsTimeoutMs?: number;
    readonly spoof?: boolean;
};

/**
 * Default deadline for the `dns: true` MX lookup. Without a deadline,
 * `dns.resolveMx` inherits the OS-level resolver timeout — typically
 * tens of seconds — which lets a slow or unresponsive authoritative
 * name server stall the validating request for the full window. A
 * caller submitting a string of unresolvable-but-syntactically-valid
 * addresses could exhaust server concurrency before any error
 * surfaces. 8 seconds is a pragmatic balance: long enough for
 * healthy resolvers under load, short enough that a hostile or
 * broken domain can't be used as a request-stalling primitive.
 * Userland can tune this per call via `EmailOptions.dnsTimeoutMs`.
 */
const DEFAULT_DNS_TIMEOUT_MS = 8000;

type MxRecord = { readonly exchange: string; readonly priority: number };

/**
 * Email validation with several intensity levels:
 *
 * - **Default**: pragmatic HTML5/WHATWG-style regex.
 * - **`strict: true`**: stricter RFC-style structural check (no
 *   IP-literal domains, no quoted local-parts, must have at least one
 *   dot in the domain).
 * - **`noWarnings: true`**: same as strict but also rejects double
 *   dots, leading/trailing dots in the local part, and other RFC
 *   "warning" cases that are technically legal but rarely intentional.
 * - **`dns: true`**: verifies the domain has at least one MX record.
 *   This makes the rule async. The lookup is bounded by
 *   `dnsTimeoutMs` (default 8000 ms) so a slow or unresponsive name
 *   server can't stall the request.
 * - **`dnsTimeoutMs: number`**: override the DNS deadline in
 *   milliseconds. Only meaningful in combination with `dns: true`.
 * - **`spoof: true`**: rejects mixed-script local parts (Latin +
 *   non-Latin) to defeat homograph attacks.
 *
 * Options compose; passing several intensifies the validation. The
 * cheap checks always run first so DNS lookups never happen on
 * structurally-invalid input.
 */
export class EmailRule implements ValidationRule<string>
{
    public readonly name: string = "email";
    private readonly options: EmailOptions;

    public constructor(options: EmailOptions = {})
    {
        this.options = options;
    }

    public validate(value: string): RuleOutcome
    {
        if (!StringPatterns.basicEmail.test(value))
        {
            return "Must be a valid email address.";
        }

        if (this.options.strict === true || this.options.noWarnings === true)
        {
            if (!StringPatterns.strictEmail.test(value))
            {
                return "Must be a valid email address.";
            }
        }

        if (this.options.noWarnings === true)
        {
            const localPart = value.slice(0, value.lastIndexOf("@"));

            if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes(".."))
            {
                return "Must be a valid email address.";
            }
        }

        if (this.options.spoof === true)
        {
            const localPart = value.slice(0, value.lastIndexOf("@"));

            if (containsMixedScripts(localPart))
            {
                return "Email contains characters from mixed scripts.";
            }
        }

        if (this.options.dns === true)
        {
            return this.validateDomainMx(value);
        }

        return true;
    }

    /**
     * Resolve MX records for `domain`. Extracted as a protected method
     * so test subclasses can replace the network call with a
     * deterministic fixture without monkey-patching the `node:dns`
     * module. Production code never overrides this.
     */
    protected async resolveMx(domain: string): Promise<readonly MxRecord[]>
    {
        return await dns.resolveMx(domain);
    }

    private async validateDomainMx(value: string): Promise<RuleResult>
    {
        const domain = value.slice(value.lastIndexOf("@") + 1);
        const timeoutMs = this.options.dnsTimeoutMs ?? DEFAULT_DNS_TIMEOUT_MS;

        // Race the resolver call against a deadline. On timeout we emit
        // the same "no mail server" failure that an empty / errored
        // lookup produces — userland (and any attacker) sees one
        // outcome for "domain doesn't accept mail", regardless of
        // whether the cause was no MX record, a refused lookup, or a
        // resolver that exceeded its deadline.
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>(function(_resolve, reject)
        {
            timeoutHandle = setTimeout(function()
            {
                reject(new Error("DNS lookup timed out."));
            }, timeoutMs);
        });

        try
        {
            const records = await Promise.race([this.resolveMx(domain), timeoutPromise]);

            if (records.length === 0)
            {
                return "Email domain has no mail server.";
            }

            return true;
        }
        catch
        {
            return "Email domain has no mail server.";
        }
        finally
        {
            // Always clear the pending timer so a fast DNS response
            // doesn't leave the event loop with stale handles. Without
            // this, a long `dnsTimeoutMs` (or many parallel validations)
            // would keep the process alive past its useful work.
            if (timeoutHandle !== undefined)
            {
                clearTimeout(timeoutHandle);
            }
        }
    }
}

/**
 * `RegExp.prototype.test` is stateful when the pattern carries the
 * `g` (global) or `y` (sticky) flag — every call mutates `lastIndex`,
 * and the next call resumes from that position instead of position 0.
 * Userland is free to hand us such a pattern (`v.string().regex(/foo/g)`)
 * and the same `RegexRule` instance is reused across every item of an
 * `ArrayField` (rule entries are spread by reference in
 * `FieldValidator.copyBaseStateInto`), so without defensive handling
 * the alternating `lastIndex` would flip the result between pass and
 * fail on every other call.
 *
 * We defuse this two ways:
 *  1. Clone the supplied pattern at construction so we own the
 *     `RegExp` instance. The user's own regex object is never mutated
 *     (important when they share it across multiple call sites).
 *  2. Reset `lastIndex` before every `test()` so successive calls on
 *     the cloned instance are provably stateless regardless of flags.
 */
function cloneRegexForStatelessMatching(pattern: RegExp): RegExp
{
    return new RegExp(pattern.source, pattern.flags);
}

export class RegexRule implements ValidationRule<string>
{
    public readonly name: string = "regex";
    private readonly pattern: RegExp;
    private readonly fallbackMessage: string;

    public constructor(pattern: RegExp, fallbackMessage: string = "Format is invalid.")
    {
        this.pattern = cloneRegexForStatelessMatching(pattern);
        this.fallbackMessage = fallbackMessage;
    }

    public validate(value: string): RuleResult
    {
        this.pattern.lastIndex = 0;

        if (!this.pattern.test(value))
        {
            return this.fallbackMessage;
        }

        return true;
    }
}

export class NotRegexRule implements ValidationRule<string>
{
    public readonly name: string = "notRegex";
    private readonly pattern: RegExp;

    public constructor(pattern: RegExp)
    {
        this.pattern = cloneRegexForStatelessMatching(pattern);
    }

    public validate(value: string): RuleResult
    {
        this.pattern.lastIndex = 0;

        if (this.pattern.test(value))
        {
            return "Format is invalid.";
        }

        return true;
    }
}

// `MatchesRule` is an alias of `RegexRule` so the StringField chain can
// expose both `.matches(pattern)` and `.regex(pattern)` with sensible
// per-rule names in error keys.
export class MatchesRule extends RegexRule
{
    public override readonly name: string = "matches";
}

export class AlphaRule implements ValidationRule<string>
{
    public readonly name: string = "alpha";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.alpha.test(value))
        {
            return "Must contain only letters.";
        }

        return true;
    }
}

export class AlphaNumericRule implements ValidationRule<string>
{
    public readonly name: string = "alphaNumeric";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.alphaNumeric.test(value))
        {
            return "Must contain only letters and numbers.";
        }

        return true;
    }
}

export class AlphaDashRule implements ValidationRule<string>
{
    public readonly name: string = "alphaDash";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.alphaDash.test(value))
        {
            return "Must contain only letters, numbers, dashes, and underscores.";
        }

        return true;
    }
}

export class LowercaseRule implements ValidationRule<string>
{
    public readonly name: string = "lowercase";

    public validate(value: string): RuleResult
    {
        if (value !== value.toLowerCase())
        {
            return "Must be lowercase.";
        }

        return true;
    }
}

export class UppercaseRule implements ValidationRule<string>
{
    public readonly name: string = "uppercase";

    public validate(value: string): RuleResult
    {
        if (value !== value.toUpperCase())
        {
            return "Must be uppercase.";
        }

        return true;
    }
}

export class StartsWithRule implements ValidationRule<string>
{
    public readonly name: string = "startsWith";
    private readonly prefix: string;

    public constructor(prefix: string)
    {
        this.prefix = prefix;
    }

    public placeholders(): Record<string, unknown>
    {
        return { prefix: this.prefix };
    }

    public validate(value: string): RuleResult
    {
        if (!value.startsWith(this.prefix))
        {
            return "Must start with \":prefix\".";
        }

        return true;
    }
}

export class EndsWithRule implements ValidationRule<string>
{
    public readonly name: string = "endsWith";
    private readonly suffix: string;

    public constructor(suffix: string)
    {
        this.suffix = suffix;
    }

    public placeholders(): Record<string, unknown>
    {
        return { suffix: this.suffix };
    }

    public validate(value: string): RuleResult
    {
        if (!value.endsWith(this.suffix))
        {
            return "Must end with \":suffix\".";
        }

        return true;
    }
}

export class ContainsRule implements ValidationRule<string>
{
    public readonly name: string = "contains";
    private readonly needle: string;

    public constructor(needle: string)
    {
        this.needle = needle;
    }

    public placeholders(): Record<string, unknown>
    {
        return { needle: this.needle };
    }

    public validate(value: string): RuleResult
    {
        if (!value.includes(this.needle))
        {
            return "Must contain \":needle\".";
        }

        return true;
    }
}

export class InRule implements ValidationRule<string>
{
    public readonly name: string = "in";
    private readonly allowed: readonly string[];

    public constructor(allowed: readonly string[])
    {
        this.allowed = allowed;
    }

    public placeholders(): Record<string, unknown>
    {
        return { values: [...this.allowed] };
    }

    public validate(value: string): RuleResult
    {
        if (!this.allowed.includes(value))
        {
            return "Must be one of: :values.";
        }

        return true;
    }
}

export class NotInRule implements ValidationRule<string>
{
    public readonly name: string = "notIn";
    private readonly disallowed: readonly string[];

    public constructor(disallowed: readonly string[])
    {
        this.disallowed = disallowed;
    }

    public placeholders(): Record<string, unknown>
    {
        return { values: [...this.disallowed] };
    }

    public validate(value: string): RuleResult
    {
        if (this.disallowed.includes(value))
        {
            return "Must not be one of: :values.";
        }

        return true;
    }
}

export class UlidRule implements ValidationRule<string>
{
    public readonly name: string = "ulid";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.ulid.test(value))
        {
            return "Must be a valid ULID.";
        }

        return true;
    }
}

export class UuidRule implements ValidationRule<string>
{
    public readonly name: string = "uuid";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.uuid.test(value))
        {
            return "Must be a valid UUID.";
        }

        return true;
    }
}

export class UrlRule implements ValidationRule<string>
{
    public readonly name: string = "url";

    public validate(value: string): RuleResult
    {
        try
        {
            const parsed = new URL(value);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
            {
                return "Must be a valid URL.";
            }
            return true;
        }
        catch
        {
            return "Must be a valid URL.";
        }
    }
}

export class IpRule implements ValidationRule<string>
{
    public readonly name: string = "ip";

    public validate(value: string): RuleResult
    {
        if (StringPatterns.ipv4.test(value) || StringPatterns.ipv6.test(value))
        {
            return true;
        }

        return "Must be a valid IP address.";
    }
}

export class Ipv4Rule implements ValidationRule<string>
{
    public readonly name: string = "ipv4";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.ipv4.test(value))
        {
            return "Must be a valid IPv4 address.";
        }

        return true;
    }
}

export class Ipv6Rule implements ValidationRule<string>
{
    public readonly name: string = "ipv6";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.ipv6.test(value))
        {
            return "Must be a valid IPv6 address.";
        }

        return true;
    }
}

export class MacAddressRule implements ValidationRule<string>
{
    public readonly name: string = "macAddress";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.macAddress.test(value))
        {
            return "Must be a valid MAC address.";
        }

        return true;
    }
}

export class JsonRule implements ValidationRule<string>
{
    public readonly name: string = "json";

    public validate(value: string): RuleResult
    {
        try
        {
            JSON.parse(value);
            return true;
        }
        catch
        {
            return "Must be valid JSON.";
        }
    }
}

export class SlugRule implements ValidationRule<string>
{
    public readonly name: string = "slug";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.slug.test(value))
        {
            return "Must be a valid slug.";
        }

        return true;
    }
}

/**
 * Detect Latin + non-Latin character mixing within a string. Used for
 * the `{ spoof: true }` email option to defeat homograph attacks (e.g.
 * Cyrillic 'а' masquerading as Latin 'a'). Returns true when both a
 * Latin character and at least one non-Latin letter co-occur.
 */
function containsMixedScripts(value: string): boolean
{
    let hasLatinLetter = false;
    let hasNonLatinLetter = false;

    for (const character of value)
    {
        const codePoint = character.codePointAt(0);

        if (codePoint === undefined)
        {
            continue;
        }

        if ((codePoint >= 0x41 && codePoint <= 0x5A) || (codePoint >= 0x61 && codePoint <= 0x7A))
        {
            hasLatinLetter = true;
            continue;
        }

        if (codePoint >= 0x80 && StringPatterns.unicodeLetter.test(character))
        {
            hasNonLatinLetter = true;
        }
    }

    return hasLatinLetter && hasNonLatinLetter;
}
