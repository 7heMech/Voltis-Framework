export const Lifetime = {
    SINGLETON: "singleton",
    TRANSIENT: "transient",
    REQUEST_SCOPED: "request-scoped",
} as const;

export type Lifetime = typeof Lifetime[keyof typeof Lifetime];
