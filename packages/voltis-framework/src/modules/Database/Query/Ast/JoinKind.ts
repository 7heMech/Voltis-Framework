/** The join kinds a `join` source carries; `lateral` is a flag beside it. */
export const JoinKind = {
    Inner: "inner",
    Left: "left",
    Right: "right",
    Full: "full",
    Cross: "cross",
} as const;

export type JoinKind = typeof JoinKind[keyof typeof JoinKind];
