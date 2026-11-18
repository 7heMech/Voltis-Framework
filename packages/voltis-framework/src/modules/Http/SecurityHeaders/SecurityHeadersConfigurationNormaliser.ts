import { isXFrameOption, XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import { isReferrerPolicy, ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { SecurityHeaderName } from "@voltis/modules/Http/SecurityHeaders/Enums/SecurityHeaderName";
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

    /**
     * What a content security policy writes where each response's nonce
     * goes. It is valid only inside a nonce source, {@link NONCE_SOURCE}.
     */
    public static readonly NONCE_PLACEHOLDER: string = "{csp-nonce}";

    /** The one place the placeholder may stand: a nonce source, with its quotes. */
    public static readonly NONCE_SOURCE: string = "'nonce-{csp-nonce}'";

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
                "must be an options object; disable individual headers with false (or null) on their own keys (e.g. { frameOptions: false })",
                configuration
            );
        }

        const securityHeadersConfig = configuration ?? {};
        const headerPairs: SecurityHeaderPair[] = [];

        const contentTypeOptionsValue = this.normaliseContentTypeOptions(securityHeadersConfig.contentTypeOptions);
        if (contentTypeOptionsValue !== null)
        {
            headerPairs.push(Object.freeze({ name: SecurityHeaderName.ContentTypeOptions, value: contentTypeOptionsValue }));
        }

        const frameOptionsValue = this.normaliseFrameOptions(securityHeadersConfig.frameOptions);
        if (frameOptionsValue !== null)
        {
            headerPairs.push(Object.freeze({ name: SecurityHeaderName.FrameOptions, value: frameOptionsValue }));
        }

        const referrerPolicyValue = this.normaliseReferrerPolicy(securityHeadersConfig.referrerPolicy);
        if (referrerPolicyValue !== null)
        {
            headerPairs.push(Object.freeze({ name: SecurityHeaderName.ReferrerPolicy, value: referrerPolicyValue }));
        }

        const xssProtectionValue = this.normaliseXssProtection(securityHeadersConfig.xssProtection);
        if (xssProtectionValue !== null)
        {
            headerPairs.push(Object.freeze({ name: SecurityHeaderName.XssProtection, value: xssProtectionValue }));
        }

        const contentSecurityPolicyPair = this.normaliseContentSecurityPolicy(securityHeadersConfig.contentSecurityPolicy);
        if (contentSecurityPolicyPair !== null)
        {
            headerPairs.push(contentSecurityPolicyPair);
        }

        const permissionsPolicyValue = this.normalisePermissionsPolicy(securityHeadersConfig.permissionsPolicy);
        if (permissionsPolicyValue !== null)
        {
            headerPairs.push(Object.freeze({ name: SecurityHeaderName.PermissionsPolicy, value: permissionsPolicyValue }));
        }

        return Object.freeze({
            headers: Object.freeze(headerPairs),
            hsts: this.normaliseHsts(securityHeadersConfig.hsts),
            contentSecurityPolicyUsesNonce: contentSecurityPolicyPair !== null
                && contentSecurityPolicyPair.value.includes(SecurityHeadersConfigurationNormaliser.NONCE_PLACEHOLDER),
        });
    }

    private normaliseContentTypeOptions(configuredValue: false | null | "nosniff" | undefined): string | null
    {
        if (configuredValue === false || configuredValue === null)
        {
            return null;
        }

        if (configuredValue === undefined || configuredValue === "nosniff")
        {
            return "nosniff";
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.contentTypeOptions' config value",
            "must be false, null, or the literal 'nosniff'",
            configuredValue
        );
    }

    private normaliseFrameOptions(configuredValue: false | null | XFrameOption | undefined): string | null
    {
        if (configuredValue === false || configuredValue === null)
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
            "must be false, null, 'DENY', or 'SAMEORIGIN'",
            configuredValue
        );
    }

    private normaliseReferrerPolicy(configuredValue: false | null | ReferrerPolicy | undefined): string | null
    {
        if (configuredValue === false || configuredValue === null)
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
            "must be false, null, or a valid Referrer-Policy token such as 'strict-origin-when-cross-origin'",
            configuredValue
        );
    }

    private normaliseXssProtection(configuredValue: false | null | "0" | undefined): string | null
    {
        if (configuredValue === false || configuredValue === null)
        {
            return null;
        }

        if (configuredValue === undefined || configuredValue === "0")
        {
            return "0";
        }

        throw new InvalidSecurityHeadersConfigError(
            "The 'http.securityHeaders.xssProtection' config value",
            "must be false, null, or the literal '0' — the legacy auditor can only be kept disabled",
            configuredValue
        );
    }

    private normaliseHsts(configuredValue: false | null | HttpSecurityHeadersHstsConfigShape | undefined): NormalisedHstsPolicy | null
    {
        // HSTS is OPT-IN: absent, false, and null all leave it off. Unlike the
        // four browser-behaviour defaults above, HSTS makes a durable promise
        // about the app's own deployment — "HTTPS only, for max-age seconds" —
        // and the framework must not make that promise for an app that never
        // said it serves HTTPS. Enabling is the options object; an empty one
        // takes the standard policy (one year, includeSubDomains).
        if (configuredValue === undefined || configuredValue === false || configuredValue === null)
        {
            return null;
        }

        if (this.isOptionsObject(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts' config value",
                "must be false, null, or an options object (an empty object enables the standard one-year policy)",
                configuredValue
            );
        }

        const hstsConfig = configuredValue;

        // null on the value-carrying key reads as "off" — there is no HSTS
        // policy without a max-age, so nulling it switches the header off.
        if (hstsConfig.maxAgeSeconds === null)
        {
            return null;
        }

        const maxAgeSeconds = hstsConfig.maxAgeSeconds ?? SecurityHeadersConfigurationNormaliser.DEFAULT_HSTS_MAX_AGE_SECONDS;

        if (Number.isSafeInteger(maxAgeSeconds) === false || maxAgeSeconds < 0)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.maxAgeSeconds' config value",
                "must be a non-negative safe integer number of seconds",
                hstsConfig.maxAgeSeconds
            );
        }

        // On the boolean sub-options null reads as "that option off" — an
        // explicit spelling of false, never a silent fall-through to the
        // default the way `??` alone would treat it.
        const includeSubDomains = hstsConfig.includeSubDomains === null
            ? false
            : (hstsConfig.includeSubDomains ?? true);
        const preload = hstsConfig.preload === null
            ? false
            : (hstsConfig.preload ?? false);

        if (typeof includeSubDomains !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.includeSubDomains' config value",
                "must be a boolean (or null for off)",
                hstsConfig.includeSubDomains
            );
        }

        if (typeof preload !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.hsts.preload' config value",
                "must be a boolean (or null for off)",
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
        configuredValue: false | null | HttpSecurityHeadersCspConfigShape | undefined
    ): SecurityHeaderPair | null
    {
        if (configuredValue === false || configuredValue === null || configuredValue === undefined)
        {
            return null;
        }

        if (this.isOptionsObject(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy' config value",
                "must be false, null, or an options object with a 'policy' string",
                configuredValue
            );
        }

        // null on the value-carrying key reads as "off" — there is no CSP
        // without a policy string, so nulling it switches the header off.
        if (configuredValue.policy === null)
        {
            return null;
        }

        if (this.isHeaderSafeValue(configuredValue.policy) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "must be a non-empty header-safe string (visible ASCII, with spaces and tabs only between visible characters)",
                configuredValue.policy
            );
        }

        // Outside a nonce source the placeholder would be replaced with a
        // bare random string the browser reads as an unknown source, so
        // the policy would quietly allow less than its author meant.
        const policyOutsideNonceSources = configuredValue.policy
            .replaceAll(SecurityHeadersConfigurationNormaliser.NONCE_SOURCE, "");

        if (policyOutsideNonceSources.includes(SecurityHeadersConfigurationNormaliser.NONCE_PLACEHOLDER))
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy.policy' config value",
                "may hold the {csp-nonce} placeholder only as a nonce source, written 'nonce-{csp-nonce}' with its quotes",
                configuredValue.policy
            );
        }

        const reportOnly = configuredValue.reportOnly === null
            ? false
            : (configuredValue.reportOnly ?? false);

        if (typeof reportOnly !== "boolean")
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.contentSecurityPolicy.reportOnly' config value",
                "must be a boolean (or null for off)",
                configuredValue.reportOnly
            );
        }

        return Object.freeze({
            name: reportOnly ? SecurityHeaderName.ContentSecurityPolicyReportOnly : SecurityHeaderName.ContentSecurityPolicy,
            value: configuredValue.policy,
        });
    }

    private normalisePermissionsPolicy(configuredValue: false | null | string | undefined): string | null
    {
        if (configuredValue === false || configuredValue === null || configuredValue === undefined)
        {
            return null;
        }

        if (this.isHeaderSafeValue(configuredValue) === false)
        {
            throw new InvalidSecurityHeadersConfigError(
                "The 'http.securityHeaders.permissionsPolicy' config value",
                "must be false, null, or a non-empty header-safe string (visible ASCII, with spaces and tabs only between visible characters)",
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
