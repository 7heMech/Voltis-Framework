/**
 * An answer's body as the client read it: parsed when it is JSON, its
 * text when it is not, and `null` when it has none.
 */
export type AnswerBody = {
    readonly isJson: boolean;
    readonly value: unknown;
};
