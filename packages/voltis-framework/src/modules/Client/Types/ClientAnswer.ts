import type { AnswerBody } from "./AnswerBody";

/**
 * One answer the server gave the client, read to its end: its status,
 * its body, and whether it carried the session's CSRF token in the
 * `X-CSRF-Token` header.
 */
export type ClientAnswer = {
    readonly status: number;

    /** Whether the status is in the `2xx` range. */
    readonly ok: boolean;
    readonly body: AnswerBody;
    readonly carriedCsrfToken: boolean;
};
