/**
 * The ids of the user a request acts as: `userId` is `null` for a
 * guest, and `impersonatorId` is the user behind them while signed in
 * as another user, `null` otherwise.
 */
export type RequestLogUserIds = {
    readonly userId: string | number | null;
    readonly impersonatorId: string | number | null;
};

/**
 * Answers the ids of the user a request acts as at the moment it is
 * called. The Auth module attaches one to the logger's request frame
 * when it loads a request's user, and the logger calls it for each
 * record, so a record always carries the ids as they are when it is
 * logged. Logging declares it, and never imports Auth.
 */
export type RequestLogUserIdsReader = () => RequestLogUserIds;
