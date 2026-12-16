import type { CsrfComparedOrigins } from "#voltis/modules/Http/Types/CsrfComparedOrigins";
import type { RequestOrigin } from "#voltis/modules/Session/Enums/RequestOrigin";

/**
 * What the CSRF check made of one request: where it came from, and the
 * values that judgement was read from, for a refusal's log record.
 */
export type RequestOriginReading = {
    readonly origin: RequestOrigin;
    readonly comparedOrigins: CsrfComparedOrigins;
};
