import { SessionSchema } from 'voltis/session';

// The app-wide notice a redirect flashes for the page it leads to, such as
// "Saved": readable on the next request, then removed. Several modules
// flash it, so it lives in shared/ rather than in one module.
export const NoticeSession = SessionSchema.define('notice', {
    status: SessionSchema.value<string>(),
});
