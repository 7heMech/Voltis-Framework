import { isIP } from "node:net";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { SessionClient } from "@voltis/modules/Session/Types/SessionClient";

/**
 * Reads what a session stores about a request's client. Both values
 * come from outside the process, so each is kept only inside the domain
 * its column and its readers can carry.
 */
export class SessionClientReader
{
    public static readonly displayName: string = "SessionClientReader";

    /** Longer user agents are cut here: the column holds a description, not a payload. */
    public static readonly MAXIMUM_USER_AGENT_LENGTH: number = 1024;

    /** Printable ASCII, which is what a `User-Agent` header is made of. */
    private static readonly PRINTABLE_ASCII_PATTERN: RegExp = /^[\x20-\x7E]+$/u;

    public static read(request: HttpRequest): SessionClient
    {
        return {
            ipAddress: SessionClientReader.storableIpAddress(request.clientIp()),
            userAgent: SessionClientReader.storableUserAgent(request.header("User-Agent")),
            isSecureRequest: request.secure(),
        };
    }

    /**
     * A header's value arrives as bytes with no declared encoding, so one
     * holding anything but printable ASCII is not stored at all: decoding it
     * by guesswork would store corrupted text.
     */
    private static storableUserAgent(userAgent: string | null): string | null
    {
        if (userAgent === null || SessionClientReader.PRINTABLE_ASCII_PATTERN.test(userAgent) === false)
        {
            return null;
        }

        return userAgent.slice(0, SessionClientReader.MAXIMUM_USER_AGENT_LENGTH);
    }

    private static storableIpAddress(ipAddress: string | null): string | null
    {
        return ipAddress !== null && isIP(ipAddress) !== 0 ? ipAddress : null;
    }
}
