export class CalendarModule
{
    // TODO: extend Module base class once module system is implemented

    public register(): void
    {
        // Only explicit interface → concrete bindings the container cannot auto-resolve:
        // TODO: this.bind(CalendarEventRepositoryInterface, CalendarEventRepository);
        // TODO: this.bind(CalendarSyncServiceInterface, GoogleCalendarAdapter);
        // Concrete domain services in Domain/Services/ auto-resolve and do not need
        // explicit bindings here unless they later depend on interfaces.
    }

    public boot(): void
    {
        // Runs after ALL modules have registered — safe to resolve other services here.
        // TODO: post-registration setup (subscribe to events, configure services, etc.)
    }

    // Future optional hooks (all deferred):
    // routes()     — override auto-discovered route files for this module
    // config()     — declare module config schema/defaults merged with global config
    // middleware() — register module-level middleware aliases or groups
    // events()     — register event listeners/subscribers
    // commands()   — register or discover CLI commands provided by this module
    // jobs()       — register or discover queued jobs provided by this module
    // schedule()   — register scheduled tasks
}
