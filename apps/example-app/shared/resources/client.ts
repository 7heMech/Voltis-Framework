import { VoltisClient } from 'voltis/client';

/**
 * The client every page calls the application through. It sends and reads
 * JSON, with the session's cookie and its CSRF token, and only to this
 * application's own address.
 */
export const client = new VoltisClient();
