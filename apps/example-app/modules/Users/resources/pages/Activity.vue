<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

// A stream of events for the signed-in user, kept open with an EventSource.
//
// The framework ends the stream when the user's session ends. Signing out
// here shows it: the stream stops at once, the browser tries to open it
// again, the server answers that nobody is signed in, and it stays closed.

/** How many of the newest events the page keeps on show. */
const SHOWN_EVENT_COUNT = 12;

const events = ref<string[]>([]);
const streamState = ref<'opening' | 'open' | 'ended'>('opening');

/** How the page says each state of the stream. */
const STREAM_STATE_WORDS = { opening: 'is opening', open: 'is open', ended: 'has ended' } as const;

let stream: EventSource | undefined;

function show(line: string): void
{
    events.value = [`${new Date().toLocaleTimeString()}  ${line}`, ...events.value].slice(0, SHOWN_EVENT_COUNT);
}

onMounted(() =>
{
    stream = new EventSource('/data/users/me/activity');

    stream.addEventListener('connected', () =>
    {
        streamState.value = 'open';
        show('The stream is open.');
    });

    stream.addEventListener('pulse', () => show('A pulse arrived.'));

    stream.addEventListener('error', () =>
    {
        // The browser opens an ended stream again by itself. Once the
        // server refuses it, the EventSource is closed for good.
        if (stream?.readyState === EventSource.CLOSED)
        {
            streamState.value = 'ended';
            show('The stream has ended, and the server will not open it again.');
        }
        else
        {
            show('The stream ended. The browser is asking for it again.');
        }
    });
});

onUnmounted(() =>
{
    stream?.close();
});

/** Signs out and stays on the page, so the stream can be seen to end. */
async function signOutHere(): Promise<void>
{
    try
    {
        await client.post('/action/users/sign-out');
    }
    catch (signOutError)
    {
        show('We could not sign you out just now. Try again.');
        console.error('The activity page could not post to /action/users/sign-out.', signOutError);

        return;
    }

    // The token belonged to the session that just ended.
    client.forgetCsrfToken();
    auth.forgetUser();
    show('You signed out.');
}
</script>

<template>
    <main class="page">
        <h1>Your activity</h1>

        <p class="muted">
            This page keeps a stream open from <code>/data/users/me/activity</code>, which sends a pulse every few
            seconds. The stream belongs to your session, and ends when it does.
        </p>

        <p>
            The stream <strong>{{ STREAM_STATE_WORDS[streamState] }}</strong>.
        </p>

        <ul class="events">
            <li v-for="event in events" :key="event">{{ event }}</li>
        </ul>

        <button v-if="auth.user" class="button button-quiet" type="button" @click="signOutHere">
            Sign out, and watch the stream end
        </button>

        <p v-else class="page-links">
            <RouterLink :to="usersPages.signIn">Sign in again</RouterLink>
        </p>
    </main>
</template>

<style scoped>
.events {
    margin: 1rem 0 0;
    padding: 0;
    list-style: none;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.875rem;
}

.events li + li {
    margin-top: 0.25rem;
}

code {
    padding: 0.1rem 0.35rem;
    border-radius: 0.375rem;
    font-size: 0.875em;
    background: #EDE9FE;
}
</style>
