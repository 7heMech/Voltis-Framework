/**
 * What a request says about where it came from, as a session stores it.
 */
export type SessionClient = {
    /** The client's IP address, or `null` when the request carried none that reads as one. */
    readonly ipAddress: string | null;

    /** The `User-Agent` header, or `null` when it is absent or not storable. */
    readonly userAgent: string | null;

    /** Whether the request arrived over HTTPS, which decides the cookie's `Secure` attribute. */
    readonly isSecureRequest: boolean;
};
