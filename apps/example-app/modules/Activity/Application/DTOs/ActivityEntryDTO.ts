// One thing the Activity module's listeners recorded.
export interface ActivityEntryDTO
{
    /**
     * What happened: 'ping', 'ping-acknowledged', 'ping-audited',
     * 'activity-seen', 'calendar-event-created' or 'demo-user-created'.
     */
    readonly kind: string;

    /** The id the activity is about: a ping's, a calendar event's, a demo user's. */
    readonly subject: string;

    /** The listener that recorded it. */
    readonly heardBy: string;

    /** When the event it records occurred, in ISO 8601. */
    readonly occurredAt: string;
}
