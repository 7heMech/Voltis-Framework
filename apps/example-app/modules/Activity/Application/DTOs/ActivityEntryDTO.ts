// One thing the Activity module's listeners recorded.
export interface ActivityEntryDTO
{
    /**
     * What happened: 'ping', 'ping-acknowledged', 'ping-audited',
     * 'activity-seen', 'calendar-event-created', 'calendar-synced' or
     * 'demo-user-created'.
     */
    readonly kind: string;

    /**
     * What the activity is about: a ping's id, a calendar event's, a demo
     * user's, or the name of a calendar provider that was synced.
     */
    readonly subject: string;

    /** The listener that recorded it. */
    readonly heardBy: string;

    /** When the event it records occurred, in ISO 8601. */
    readonly occurredAt: string;
}
