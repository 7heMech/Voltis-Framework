import { SessionSchema } from 'voltis/session';

// The values the session demo keeps for a visitor: how many times they
// opened the demo page. The stored key is 'session_demo.page_views'.
export const DemoSession = SessionSchema.define('session_demo', {
    pageViews: SessionSchema.value<number>({ storedAs: 'page_views' }),
});
