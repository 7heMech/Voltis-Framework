<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { RequestFailedError } from 'voltis/client';
import type { CalendarEventJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';
import { client } from '@shared/resources/client';

const route = useRoute();

// What the page is showing: the event, that there is none with this id,
// that it could not be read, or nothing yet while the request is out.
const event = ref<CalendarEventJson | null>(null);
const outcome = ref<'loading' | 'found' | 'missing' | 'failed'>('loading');

async function loadEvent(id: string): Promise<void>
{
    outcome.value = 'loading';

    try
    {
        const { data: loadedEvent } = await client.get<CalendarEventJson>(`/data/calendar/events/${encodeURIComponent(id)}`);

        event.value = loadedEvent;
        outcome.value = 'found';
    }
    catch (loadError)
    {
        // The server answers an id it does not know with a 404, which is an
        // outcome to show. Anything else is a fault.
        const isMissing = loadError instanceof RequestFailedError && loadError.status === 404;

        outcome.value = isMissing ? 'missing' : 'failed';

        if (isMissing === false)
        {
            console.error('The calendar could not read an event.', loadError);
        }
    }
}

// The same component shows every event, so it reads again when the id in
// the address changes, and once at the start.
watch(() => String(route.params.id), loadEvent, { immediate: true });
</script>

<template>
    <main class="page">
        <p><RouterLink :to="{ name: 'calendar.index' }">← The calendar</RouterLink></p>

        <template v-if="outcome === 'found' && event">
            <h1>{{ event.title }}</h1>
            <p class="muted">{{ event.date }}</p>
            <p>Event <code>{{ event.id }}</code>, read from <code>/data/calendar/events/{{ event.id }}</code>.</p>
        </template>

        <template v-else-if="outcome === 'missing'">
            <h1>No such event</h1>
            <p>There is no event with this id. The server answered this page's address with a 404 too.</p>
        </template>

        <p v-else-if="outcome === 'failed'" class="muted">The event could not be loaded.</p>

        <p v-else class="muted">Loading the event…</p>
    </main>
</template>

<style scoped>
code {
    padding: 0.1rem 0.35rem;
    border-radius: 0.375rem;
    font-size: 0.875em;
    background: #EDE9FE;
}
</style>
