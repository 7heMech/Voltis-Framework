/**
 * What kind of device a session's user agent describes. `bot` is a
 * crawler or a monitor, and `ai-agent` a crawler or an agent that works
 * for an AI system.
 *
 * A user agent is whatever the client says it is, and an agent driving
 * an ordinary browser looks like that browser, so this is information
 * for a list of devices and never a security signal.
 */
export const SessionDeviceType = {
    Desktop: "desktop",
    Mobile: "mobile",
    Tablet: "tablet",
    Tv: "tv",
    Bot: "bot",
    AiAgent: "ai-agent",
} as const;

export type SessionDeviceType = typeof SessionDeviceType[keyof typeof SessionDeviceType];
