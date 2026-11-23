<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { RequestFailedError } from 'voltis/client';
import type { FieldErrors } from 'voltis/client';
import type { CreateEventInput } from '@modules/Calendar/Interface/Requests/CreateEventInput';
import type {
    CalendarEventJson,
    CalendarEventListJson,
    CreatedCalendarEventJson,
} from '@modules/Calendar/Interface/Resources/CalendarEventJson';
import { client } from '@shared/resources/client';

const events = ref<readonly CalendarEventJson[]>([]);
const listProblem = ref<string | null>(null);

// The new-event form. The two times are what a datetime-local input holds:
// a date and a time with no zone.
const form = reactive({ title: '', startsAt: '', endsAt: '' });
const fieldErrors = ref<FieldErrors<CreateEventInput>>({});
const formNotice = ref<string | null>(null);
const formProblem = ref<string | null>(null);
const isSaving = ref(false);

onMounted(async () =>
{
    try
    {
        const { data: eventList } = await client.get<CalendarEventListJson>('/data/calendar/events');

        events.value = eventList.data;
    }
    catch (loadError)
    {
        listProblem.value = 'The events could not be loaded.';
        console.error('The calendar could not read /data/calendar/events.', loadError);
    }
});

/**
 * A datetime-local value as the server takes a time: with the offset of
 * the visitor's own zone. An empty or unreadable value is sent as it is,
 * for the server's validation to refuse with its own message.
 */
function withOffset(localDateTime: string): string
{
    const instant = new Date(localDateTime);

    return Number.isNaN(instant.getTime()) ? localDateTime : instant.toISOString();
}

async function createEvent(): Promise<void>
{
    isSaving.value = true;
    fieldErrors.value = {};
    formNotice.value = null;
    formProblem.value = null;

    const input: CreateEventInput = {
        title: form.title,
        startsAt: withOffset(form.startsAt),
        endsAt: withOffset(form.endsAt),
    };

    try
    {
        const response = await client.post<CreatedCalendarEventJson, CreateEventInput>('/action/calendar/events', input);

        if (response.ok)
        {
            formNotice.value = `Event ${response.data.id} was created.`;
            form.title = '';
            form.startsAt = '';
            form.endsAt = '';
        }
        else
        {
            // A failed validation is returned, not thrown: the form shows
            // each field's messages beside the field.
            fieldErrors.value = response.error.fields;
        }
    }
    catch (saveError)
    {
        formProblem.value = saveError instanceof RequestFailedError
            ? `The server could not save the event (${saveError.status}).`
            : 'The event could not be sent.';
        console.error('The calendar could not post to /action/calendar/events.', saveError);
    }
    finally
    {
        isSaving.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Calendar</h1>
        <p class="muted">
            A Vue page. It read these events from <code>/data/calendar/events</code>, through the client
            every page shares.
        </p>

        <p v-if="listProblem" class="problem">{{ listProblem }}</p>
        <ul v-else class="events">
            <li v-for="event in events" :key="event.id">
                <RouterLink :to="{ name: 'calendar.show', params: { id: event.id } }">{{ event.title }}</RouterLink>
                <span class="muted">{{ event.date }}</span>
            </li>
        </ul>

        <h2>New event</h2>
        <p class="muted">
            Send it empty to see the server's validation messages. The list above is a fixed sample,
            so a created event does not appear in it.
        </p>

        <form class="event-form" @submit.prevent="createEvent">
            <label class="field">
                <span class="field-label">Title</span>
                <input v-model="form.title" type="text" name="title">
                <span v-for="message in fieldErrors.title" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Starts</span>
                <input v-model="form.startsAt" type="datetime-local" name="startsAt">
                <span v-for="message in fieldErrors.startsAt" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Ends</span>
                <input v-model="form.endsAt" type="datetime-local" name="endsAt">
                <span v-for="message in fieldErrors.endsAt" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isSaving">Create event</button>
        </form>

        <p v-if="formNotice" class="notice">{{ formNotice }}</p>
        <p v-if="formProblem" class="problem">{{ formProblem }}</p>

        <p class="page-links">
            <a href="/">The front page</a>, which the server renders.
        </p>
    </main>
</template>

<style scoped>
h2 {
    margin: 2.5rem 0 0.5rem;
    font-size: 1.25rem;
}

.events {
    margin: 1.5rem 0 0;
    padding: 0;
    list-style: none;
}

.events li {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.75rem 1rem;
    border: 1px solid #E2E8F0;
    border-radius: 0.75rem;
    background: #FFFFFF;
}

.events li + li {
    margin-top: 0.5rem;
}

.field {
    display: block;
    margin-top: 1rem;
}

.field-label {
    display: block;
    font-weight: 600;
}

.field input {
    display: block;
    width: 100%;
    margin-top: 0.375rem;
    padding: 0.625rem 0.75rem;
    border: 1px solid #CBD5E1;
    border-radius: 0.5rem;
    font: inherit;
}

.field-error {
    display: block;
    margin-top: 0.375rem;
    font-size: 0.875rem;
    color: #B91C1C;
}

.button {
    margin-top: 1.5rem;
    padding: 0.625rem 1.25rem;
    border: 0;
    border-radius: 0.5rem;
    font: inherit;
    font-weight: 600;
    color: #FFFFFF;
    background: #3B82F6;
    cursor: pointer;
}

.button:disabled {
    opacity: 0.6;
    cursor: default;
}

.notice,
.problem {
    margin-top: 1.25rem;
    padding: 0.75rem 1rem;
    border-radius: 0.5rem;
}

.notice {
    border: 1px solid #A7F3D0;
    background: #ECFDF5;
}

.problem {
    border: 1px solid #FECACA;
    background: #FEF2F2;
}

.page-links {
    margin-top: 2.5rem;
}

code {
    padding: 0.1rem 0.35rem;
    border-radius: 0.375rem;
    font-size: 0.875em;
    background: #EDE9FE;
}
</style>
