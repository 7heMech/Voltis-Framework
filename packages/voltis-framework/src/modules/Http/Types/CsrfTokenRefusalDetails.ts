import type { CsrfComparedOrigins } from "@voltis/modules/Http/Types/CsrfComparedOrigins";

/** What the CSRF middleware found when it refused a request's token. */
export type CsrfTokenRefusalDetails = {
    /** Whether the browser marked the request as sent from one of the application's own pages. */
    readonly isFromOwnPage: boolean;

    /**
     * Whether the request sent a token at all, in the header or in a
     * form's field. `false` when it sent none, or an empty one.
     */
    readonly hasSubmittedToken: boolean;

    /** What the request said of where it came from, beside the application's own origin. */
    readonly comparedOrigins: CsrfComparedOrigins;
};
