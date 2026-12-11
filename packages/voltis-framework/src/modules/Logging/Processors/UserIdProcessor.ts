import type { ProcessorContract } from "#voltis/modules/Logging/Contracts/ProcessorContract";
import { RequestLogFrame } from "#voltis/modules/Logging/Internal/RequestLogFrame";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

/**
 * Adds the id of the user a request acts as to every record logged
 * while a signed-in request runs, as `extra.userId`, and the id of the
 * user behind them as `extra.impersonatorId` while that request is
 * signed in as another user.
 *
 * It writes ids and nothing else: never an address, a name or any other
 * column of the users table. A guest's records carry neither field, and
 * so do a job's and a console command's: a job queued by a signed-in
 * request does not carry that request's user. A record made before the
 * request's user was loaded carries neither.
 *
 * The ids are read from the logger's request frame at each record,
 * through the reader the Auth module attaches when it loads the
 * request's user, so they are the ids as they are when the record is
 * logged.
 */
export class UserIdProcessor implements ProcessorContract
{
    public process(record: LogRecord): LogRecord
    {
        const { userId, impersonatorId } = RequestLogFrame.currentUserIds();

        if (userId !== null)
        {
            record.extra.userId = userId;
        }

        if (impersonatorId !== null)
        {
            record.extra.impersonatorId = impersonatorId;
        }

        return record;
    }
}
