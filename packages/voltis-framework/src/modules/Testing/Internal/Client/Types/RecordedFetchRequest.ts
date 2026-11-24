/** One request a `ScriptedFetch` was sent, as the client built it. */
export type RecordedFetchRequest = {
    readonly address: string;
    readonly method: string;

    /** Each header, by its name lower-cased. */
    readonly headers: Readonly<Record<string, string>>;

    /** The body, when it was text, or `null` for none. */
    readonly body: string | null;

    readonly credentials: RequestInit["credentials"] | null;
    readonly redirect: RequestInit["redirect"] | null;

    /** The signal the request was sent with, or `null` for none. */
    readonly signal: AbortSignal | null;
};
