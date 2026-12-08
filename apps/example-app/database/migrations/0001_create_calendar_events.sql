-- The Calendar module's events, declared in
-- modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable.ts.
-- "if not exists", so a database that already has the table, built by
-- hand, takes this migration as run.
create table if not exists calendar_events (
    id uuid primary key,
    title varchar(255) not null,
    date timestamp(3) not null,
    created_at timestamptz(3) not null default now(),
    updated_at timestamptz(3) not null default now()
);
