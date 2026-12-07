<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

/**
 * Shown by App.vue in place of a page whose route needs to know who is
 * signed in, one whose meta has `usesAuth`, `requiresAuth` or
 * `requiresVerifiedEmail`, when the page could not find out: its request
 * to the server for the signed-in user failed, because the server could
 * not be reached, did not answer in time, or answered with an error, as
 * it does while its database is down.
 *
 * Without it, such a page would take the person for signed out, and send
 * someone who is signed in to the sign-in page. The message is chosen
 * here by the kind of failure. What the server said about the failure is
 * for its own log, and is never shown.
 */

const route = useRoute();
const router = useRouter();
const isTrying = ref(false);

/** Asks the server again, and opens the page once it has answered. */
async function tryAgain(): Promise<void>
{
    isTrying.value = true;

    await auth.load(client);

    isTrying.value = false;

    if (auth.loadFailure === null)
    {
        // Opened again, the page is checked against who the server says is signed in.
        await router.replace({ path: route.path, query: route.query, hash: route.hash, force: true });
    }
}
</script>

<template>
    <main class="page">
        <h1>This page can't load right now</h1>

        <p v-if="auth.loadFailure === 'server-unreachable'" class="muted">
            We couldn't reach the server. Check your connection, then try again.
        </p>
        <p v-else-if="auth.loadFailure === 'server-timed-out'" class="muted">
            The server is taking too long to answer. Try again in a moment.
        </p>
        <p v-else class="muted">
            Something went wrong on our side. Try again in a moment.
        </p>

        <button class="button" type="button" :disabled="isTrying" @click="tryAgain">Try again</button>
    </main>
</template>
