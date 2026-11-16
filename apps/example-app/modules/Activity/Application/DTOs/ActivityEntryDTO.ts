// One thing the Activity module's listeners recorded.
export interface ActivityEntryDTO
{
    /**
     * What happened: 'ping', 'ping-acknowledged', 'ping-audited',
     * 'activity-seen', 'calendar-event-created', 'calendar-synced',
     * 'demo-user-created' or 'session-signed-in'.
     */
    readonly kind: string;

    /**
     * What the activity is about: a ping's id, a calendar event's, a demo
     * user's, the name of a calendar provider that was synced, or the id
     * of a user who signed in.
     */
    readonly subject: string;

    /** The listener that recorded it. */
    readonly heardBy: string;

    /** When the event it records occurred, in ISO 8601. */
    readonly occurredAt: string;
}
