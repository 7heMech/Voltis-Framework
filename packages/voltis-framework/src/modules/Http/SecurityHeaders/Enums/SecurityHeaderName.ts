/**
 * Every response-header NAME the security-headers feature can emit — the
 * single registry both the configuration normaliser (pair construction) and
 * the stamper's error-path preservation sweep read from, so the two can
 * never drift: a header added here is automatically preserved across the
 * error path's response reset. New headers (e.g. a future COOP / CORP pair)
 * are added here first.
 */
export const SecurityHeaderName = {
    ContentTypeOptions: "X-Content-Type-Options",
    FrameOptions: "X-Frame-Options",
    ReferrerPolicy: "Referrer-Policy",
    XssProtection: "X-XSS-Protection",
    StrictTransportSecurity: "Strict-Transport-Security",
    ContentSecurityPolicy: "Content-Security-Policy",
    ContentSecurityPolicyReportOnly: "Content-Security-Policy-Report-Only",
    PermissionsPolicy: "Permissions-Policy",
} as const;

export type SecurityHeaderName = typeof SecurityHeaderName[keyof typeof SecurityHeaderName];
