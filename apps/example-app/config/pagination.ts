import type { PaginationConfigShape } from 'voltis/pagination';

export const paginationConfig: PaginationConfigShape = {
    /**
     * How paginate() cursors are protected on their way through the client.
     * 'encrypted' (default) hides and binds the ordering values a cursor
     * carries; 'signed' keeps them readable but tamper-evident; 'plain' is
     * inspectable and unverified. paginate({ cursor }) overrides per call.
     */
    cursor: 'encrypted',            // 'encrypted' | 'signed' | 'plain'

    // Rows per page when a request names no ?size=. paginate(request, { defaultSize }) overrides per call.
    defaultSize: 20,

    /**
     * The most a request may ask for in ?size= — a larger value is refused with a 422.
     * Must be at least defaultSize. paginate(request, { maxSize }) overrides per call.
     */
    maxSize: 100,

    /**
     * The widest window of page links urlRange() builds in one call, in pages — a wider
     * window is refused. paginateByOffset(request, { maxLinkWindow }) overrides per call;
     * null there lifts the ceiling for that page.
     */
    maxLinkWindow: 100,
};
