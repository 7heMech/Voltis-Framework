/**
 * The full-text query parsers. `WebSearch` is the default because it
 * never raises a syntax error on user-typed input; `Strict` is
 * `to_tsquery`, the explicit opt-in that does.
 */
export const TsQueryParser = {
    WebSearch: "websearch_to_tsquery",
    Strict: "to_tsquery",
    Plain: "plainto_tsquery",
    Phrase: "phraseto_tsquery",
} as const;

export type TsQueryParser = typeof TsQueryParser[keyof typeof TsQueryParser];
