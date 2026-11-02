import { Service } from '@shared/Application/Services/Service';

/**
 * A per-request marker service for the request-scope showcase: one
 * instance — and therefore one visit token — exists per HTTP request.
 * Registered request-scoped in `CalendarModule.register()`, it backs the
 * `Visit` facade, so anything running inside a request can read the same
 * token ambiently while no other request can ever observe it.
 */
export class CalendarVisit extends Service
{
    private readonly visitToken: string;

    public constructor()
    {
        super();
        this.visitToken = crypto.randomUUID();
    }

    public token(): string
    {
        return this.visitToken;
    }
}
