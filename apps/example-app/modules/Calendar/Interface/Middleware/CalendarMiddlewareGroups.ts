import { defineMiddlewareGroups } from 'voltis/http';

export const CalendarMiddlewareGroup = defineMiddlewareGroups(
    'CalendarAdmin',
    'CalendarPremium'
);
