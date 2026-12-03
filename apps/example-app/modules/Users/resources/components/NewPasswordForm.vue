<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { FieldErrors } from 'voltis/client';
import type { ResetPasswordInput } from '@modules/Users/Interface/Requests/ResetPasswordInput';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { client } from '@shared/resources/client';

// The form the reset page and the first-password page share: the page a
// mailed link opens, where a new password is chosen. The two pages post to
// the same route, and differ only in what they say.

defineProps<{
    title: string;

    /** One sentence saying what choosing the password does. */
    explanation: string;

    /** What the page says once the password is set. */
    doneMessage: string;
}>();

const route = useRoute();
const router = useRouter();

// The link's token is read from the address once, then taken out of it, so
// it does not stay in the browser's history or reach another site through
// a link on this page.
const token = typeof route.query.token === 'string' ? route.query.token : '';

void router.replace({ path: route.path });

const form = reactive({ password: '', passwordConfirmation: '' });
const fieldErrors = ref<FieldErrors<ResetPasswordInput>>({});
const isDone = ref(false);
const problem = ref<string | null>(null);
const isSending = ref(false);

async function setPassword(): Promise<void>
{
    isSending.value = true;
    fieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<undefined, ResetPasswordInput>('/action/users/password/reset', {
            token: token,
            password: form.password,
            passwordConfirmation: form.passwordConfirmation,
        });

        if (response.ok === false)
        {
            fieldErrors.value = response.error.fields;

            return;
        }

        isDone.value = true;
    }
    catch (setError)
    {
        problem.value = 'We could not set your password just now. Try again.';
        console.error('The page could not post to /action/users/password/reset.', setError);
    }
    finally
    {
        isSending.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>{{ title }}</h1>

        <template v-if="isDone">
            <p class="notice">{{ doneMessage }}</p>
            <p class="page-links">
                <RouterLink :to="usersPages.signIn">Sign in</RouterLink>
            </p>
        </template>

        <template v-else>
            <p class="muted">{{ explanation }}</p>

            <!-- A link that no longer works is the server's answer about the token. -->
            <p v-for="message in fieldErrors.token" :key="message" class="problem">
                {{ message }}
                <RouterLink :to="usersPages.forgotPassword">Ask for a new link</RouterLink>
            </p>

            <form @submit.prevent="setPassword">
                <label class="field">
                    <span class="field-label">New password</span>
                    <input v-model="form.password" type="password" name="password" autocomplete="new-password">
                    <span class="muted">At least 12 characters, with a number and a symbol.</span>
                    <span v-for="message in fieldErrors.password" :key="message" class="field-error">{{ message }}</span>
                </label>
                <label class="field">
                    <span class="field-label">Confirm new password</span>
                    <input v-model="form.passwordConfirmation" type="password" name="passwordConfirmation" autocomplete="new-password">
                    <span v-for="message in fieldErrors.passwordConfirmation" :key="message" class="field-error">{{ message }}</span>
                </label>
                <button class="button" type="submit" :disabled="isSending">Set password</button>
            </form>

            <p v-if="problem" class="problem">{{ problem }}</p>
        </template>
    </main>
</template>
