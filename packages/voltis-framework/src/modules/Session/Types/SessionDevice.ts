import type { SessionDeviceType } from "@voltis/modules/Session/Enums/SessionDeviceType";

/**
 * What a session's user agent says about the device it came from, for
 * a "your devices" list. Each field is `null` when the user agent does
 * not say, or says something that does not read as that field.
 *
 * It is read from the user agent each time it is asked for, and never
 * stored. The user agent is the client's own claim, so none of this is
 * a security signal.
 */
export type SessionDevice = {
    readonly type: SessionDeviceType | null;

    /** Such as `Chrome` or `Safari`. */
    readonly browserName: string | null;

    /** Such as `126.0.0.0`. */
    readonly browserVersion: string | null;

    /** Such as `macOS` or `Android`. */
    readonly operatingSystemName: string | null;

    /** Such as `14.5`. */
    readonly operatingSystemVersion: string | null;
};
