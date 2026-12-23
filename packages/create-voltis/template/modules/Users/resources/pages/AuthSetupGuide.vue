<script setup lang="ts">
import { ref } from 'vue';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

/**
 * The set-up guide, for the developer: shown by App.vue in place of a page
 * whose route needs to know who is signed in, one whose meta has
 * `usesAuth`, `requiresAuth` or `requiresVerifiedEmail`, until sign-in is
 * set up, with each thing that is missing and the command that puts it
 * right. Only a development build holds this file, and the route it reads
 * is registered outside production only, so none of it reaches a visitor.
 *
 * TODO (before launch): once sign-in is set up, delete the guide. It is
 * this file; AuthSetupGuide and showsSetupSteps in
 * shared/resources/App.vue, with the line that shows the guide; the setup
 * state, setupSteps and needsSetup in shared/resources/auth.ts, with the
 * places that read them, and the import.meta.env.DEV branch of its
 * reload(); and, in this module's Interface/, the /data/users/setup
 * route, UserController.setup, AuthSetupResource and AuthSetupJson.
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
        <h1>Sign-in is not set up yet</h1>

        <p class="muted">
            This page needs a database with a few tables in it. Here is what is left to do, in order.
            Run each command in the application's folder.
            The <a href="https://voltis.io/docs/auth/quick-start" target="_blank" rel="noopener noreferrer">authentication quick start</a>
            goes through each step.
        </p>

        <ol class="setup-steps">
            <li v-for="step in auth.setupSteps" :key="step.summary">
                <p>{{ step.summary }}</p>
                <p v-if="step.command"><code>{{ step.command }}</code></p>
            </li>
        </ol>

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
