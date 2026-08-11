import { isXFrameOption, XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import { isReferrerPolicy, ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { InvalidSecurityHeadersConfigError } from "@voltis/modules/Http/Config/InvalidSecurityHeadersConfigError";
import type {
    HttpSecurityHeadersConfigShape,
    HttpSecurityHeadersCspConfigShape,
    HttpSecurityHeadersHstsConfigShape,
    NormalisedHstsPolicy,
    NormalisedSecurityHeadersPolicy,
    SecurityHeaderPair,
} from "@voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";

/*
 * The shape a configured policy string must take: RFC 9110 field-content —
 * it begins and ends with a visible ASCII character, with HTAB and SP
 * permitted only between them. Two guards in one. The character set is the
 * header-injection guard: CR, LF, other C0 controls, and DEL can smuggle
 * extra headers or truncate the block, so they fail the boot instead of
 * reaching the wire (obs-text 0x80–0xFF is also excluded — CSP and
 * Permissions-Policy grammars are ASCII-only). The edge rule keeps the
 * emitted-verbatim contract honest: the Fetch Headers layer strips leading
 * and trailing OWS on set(), so a padded value could never reach the wire
 * as configured, and a whitespace-only value would collapse to an empty
 * header — both fail loud here instead.
 */
const headerSafeValuePattern = /^[\x21-\x7E](?:[\t\x20-\x7E]*[\x21-\x7E])?$/;

/**
 * Validates the optional `http.securityHeaders` config block and collapses
 * it into the frozen {@link NormalisedSecurityHeadersPolicy} the stamper
 * consumes: defaults applied, every value checked against its honest
 * domain, the HSTS value string prebuilt. Runs once at boot — a malformed
 * value throws {@link InvalidSecurityHeadersConfigError} there rather than
 * degrading responses silently at runtime.
 */
export class SecurityHeadersConfigurationNormaliser
{
    /** One year — the HSTS preload list's minimum acceptable `max-age`. */
    public static readonly DEFAULT_HSTS_MAX_AGE_SECONDS: number = 31_536_000;

    public normalise(configuration: HttpSecurityHeadersConfigShape | undefined): NormalisedSecurityHeadersPolicy
    {
        // The block's own shape is checked before any of its keys. Every
        // property read on a non-object (`false`, a number, a string, an
        // array) yields undefined, which is indistinguishable from an absent
        // block — so this gate is what stops a mis-typed block quietly
        // applying every secure default in place of the author's intent.
        // `securityHeaders: false` is the common mis-spelling: disabling is
        // per-header, `false` on each key, never on the block.
        if (configuration !== undefined && this.isOptionsObject(configuration) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders' config value",
                "must be an options object; disable individual headers with false on their own keys (e.g. { hsts: false })",
                configuration
            );
        }

        const securityHeadersConfig = configuration ?? {};
        const headerPairs: SecurityHeaderPair[] = [];

        const contentTypeOptionsValue = this.normaliseContentTypeOptions(securityHeadersConfig.contentTypeOptions);
        if (contentTypeOptionsValue !== null)
        {
            headerPairs.push(Object.freeze({ name: "X-Content-Type-Options", value: contentTypeOptionsValue }));
        }

        const frameOptionsValue = this.normaliseFrameOptions(securityHeadersConfig.frameOptions);
        if (frameOptionsValue !== null)
        {
            headerPairs.push(Object.freeze({ name: "X-Frame-Options", value: frameOptionsValue }));
        }

        const referrerPolicyValue = this.normaliseReferrerPolicy(securityHeadersConfig.referrerPolicy);
        if (referrerPolicyValue !== null)
        {
            headerPairs.push(Object.freeze({ name: "Referrer-Policy", value: referrerPolicyValue }));
        }

        const xssProtectionValue = this.normaliseXssProtection(securityHeadersConfig.xssProtection);
        if (xssProtectionValue !== null)
        {
            headerPairs.push(Object.freeze({ name: "X-XSS-Protection", value: xssProtectionValue }));
        }

        const contentSecurityPolicyPair = this.normaliseContentSecurityPolicy(securityHeadersConfig.contentSecurityPolicy);
        if (contentSecurityPolicyPair !== null)
        {
            headerPairs.push(contentSecurityPolicyPair);
        }

        const permissionsPolicyValue = this.normalisePermissionsPolicy(securityHeadersConfig.permissionsPolicy);
        if (permissionsPolicyValue !== null)
        {
            headerPairs.push(Object.freeze({ name: "Permissions-Policy", value: permissionsPolicyValue }));
        }

        return Object.freeze({
            headers: Object.freeze(headerPairs),
            hsts: this.normaliseHsts(securityHeadersConfig.hsts),
        });
    }

    private normaliseContentTypeOptions(configuredValue: false | "nosniff" | undefined): string | null
    {
        if (configuredValue === false)
        {
            return null;
        }

        if (configuredValue === undefined || configuredValue === "nosniff")
        {
            return "nosniff";
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.contentTypeOptions' config value",
            "must be false or the literal 'nosniff'",
            configuredValue
        );
    }

    private normaliseFrameOptions(configuredValue: false | XFrameOption | undefined): string | null
    {
        if (configuredValue === false)
        {
            return null;
        }

        if (configuredValue === undefined)
        {
            return XFrameOption.SameOrigin;
        }

        if (isXFrameOption(configuredValue))
        {
            return configuredValue;
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.frameOptions' config value",
            "must be false, 'DENY', or 'SAMEORIGIN'",
            configuredValue
        );
    }

    private normaliseReferrerPolicy(configuredValue: false | ReferrerPolicy | undefined): string | null
    {
        if (configuredValue === false)
        {
            return null;
        }

        if (configuredValue === undefined)
        {
            return ReferrerPolicy.StrictOriginWhenCrossOrigin;
        }

        if (isReferrerPolicy(configuredValue))
        {
            return configuredValue;
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.referrerPolicy' config value",
            "must be false or a valid Referrer-Policy token such as 'strict-origin-when-cross-origin'",
            configuredValue
        );
    }

    private normaliseXssProtection(configuredValue: false | "0" | undefined): string | null
    {
        if (configuredValue === false)
        {
            return null;
        }

        if (configuredValue === undefined || configuredValue === "0")
        {
            return "0";
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.xssProtection' config value",
            "must be false or the literal '0' — the legacy auditor can only be kept disabled",
            configuredValue
        );
    }

    private normaliseHsts(configuredValue: false | HttpSecurityHeadersHstsConfigShape | undefined): NormalisedHstsPolicy | null
    {
        if (configuredValue === false)
        {
            return null;
        }

        if (configuredValue !== undefined && this.isOptionsObject(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts' config value",
                "must be false or an options object",
                configuredValue
            );
        }

        const hstsConfig = configuredValue ?? {};
        const maxAgeSeconds = hstsConfig.maxAgeSeconds ?? SecurityHeadersConfigurationNormaliser.DEFAULT_HSTS_MAX_AGE_SECONDS;

        if (Number.isSafeInteger(maxAgeSeconds) === false || maxAgeSeconds < 0)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                hstsConfig.maxAgeSeconds
            );
        }

        const includeSubDomains = hstsConfig.includeSubDomains ?? true;
        const preload = hstsConfig.preload ?? false;

        if (typeof includeSubDomains !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.includeSubDomains' config value",
                "must be a boolean",
                hstsConfig.includeSubDomains
            );
        }

        if (typeof preload !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.preload' config value",
                "must be a boolean",
                hstsConfig.preload
            );
        }

        let headerValue = `max-age=${maxAgeSeconds}`;

        if (includeSubDomains)
        {
            headerValue += "; includeSubDomains";
        }

        if (preload)
        {
            headerValue += "; preload";
        }

        return Object.freeze({
            value: headerValue,
            maxAgeSeconds: maxAgeSeconds,
            includeSubDomains: includeSubDomains,
            preload: preload,
        });
    }

    private normaliseContentSecurityPolicy(
        configuredValue: false | HttpSecurityHeadersCspConfigShape | undefined
    ): SecurityHeaderPair | null
    {
        if (configuredValue === false || configuredValue === undefined)
        {
            return null;
        }

        if (this.isOptionsObject(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy' config value",
                "must be false or an options object with a 'policy' string",
                configuredValue
            );
        }

        if (this.isHeaderSafeValue(configuredValue.policy) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string (visible ASCII, with spaces and tabs only between visible characters)",
                configuredValue.policy
            );
        }

        const reportOnly = configuredValue.reportOnly ?? false;

        if (typeof reportOnly !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy.reportOnly' config value",
                "must be a boolean",
                configuredValue.reportOnly
            );
        }

        return Object.freeze({
            name: reportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy",
            value: configuredValue.policy,
        });
    }

    private normalisePermissionsPolicy(configuredValue: false | string | undefined): string | null
    {
        if (configuredValue === false || configuredValue === undefined)
        {
            return null;
        }

        if (this.isHeaderSafeValue(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false or a non-empty header-safe string (visible ASCII, with spaces and tabs only between visible characters)",
                configuredValue
            );
        }

        return configuredValue;
    }

    private isOptionsObject(value: unknown): value is Record<string, unknown>
    {
        return typeof value === "object" && value !== null && Array.isArray(value) === false;
    }

    private isHeaderSafeValue(value: unknown): value is string
    {
        return typeof value === "string" && headerSafeValuePattern.test(value);
    }
}
