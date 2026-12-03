<script setup lang="ts">
import { ref } from 'vue';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

/**
 * Shown by App.vue in place of a page whose route needs to know who is
 * signed in, one whose meta has `usesAuth`, `requiresAuth` or
 * `requiresVerifiedEmail`, until sign-in is set up: each thing that is
 * missing, with the command that puts it right. In production the server
 * says only whether sign-in is set up, so the page then says that signing
 * in is not available.
 *
 * TODO: link to the set-up guide once the documentation site exists.
 */

const isChecking = ref(false);

/** Asks the server again, after a command has been run. */
async function checkAgain(): Promise<void>
{
    isChecking.value = true;

    await auth.reload(client);

    isChecking.value = false;
}
</script>

<template>
    <main class="page">
        <template v-if="auth.setupSteps.length > 0">
            <h1>Sign-in is not set up yet</h1>

            <p class="muted">
                This page needs a database with a few tables in it. Here is what is left to do, in order.
                Run each command in the application's folder.
            </p>

            <ol class="setup-steps">
                <li v-for="step in auth.setupSteps" :key="step.summary">
                    <p>{{ step.summary }}</p>
                    <p v-if="step.command"><code>{{ step.command }}</code></p>
                </li>
            </ol>
        </template>

        <!-- In production the server says only that sign-in is not ready, which may also be the database being down. -->
        <template v-else>
            <h1>Signing in isn't available right now</h1>

            <p class="muted">Try again in a moment.</p>
        </template>

        <button class="button" type="button" :disabled="isChecking" @click="checkAgain">
            Check again
        </button>
    </main>
</template>

<style scoped>
.setup-steps {
    padding-left: 1.25rem;
}

.setup-steps li + li {
    margin-top: 1rem;
}

.setup-steps p {
    margin: 0.25rem 0 0;
}

code {
    padding: 0.1rem 0.35rem;
    border-radius: 0.375rem;
    font-size: 0.875em;
    background: #EDE9FE;
}
</style>
