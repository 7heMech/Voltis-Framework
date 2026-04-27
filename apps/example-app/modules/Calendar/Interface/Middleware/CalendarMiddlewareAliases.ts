import { defineMiddlewareAliases } from 'voltis/http';

export const CalendarMiddlewareAlias = defineMiddlewareAliases(
    'CalendarAuth',
    'CalendarThrottle'
);
