/**
 * What the device library read out of a user agent, before any of it is
 * trusted: each field is whatever the library handed back, which is text
 * taken from a request header. `UserAgentDescriber.deviceFrom()` keeps a
 * field only when it reads as that field.
 */
export type UserAgentReading = {
    readonly platformType: unknown;
    readonly browserName: unknown;
    readonly browserVersion: unknown;
    readonly operatingSystemName: unknown;
    readonly operatingSystemVersion: unknown;
};
