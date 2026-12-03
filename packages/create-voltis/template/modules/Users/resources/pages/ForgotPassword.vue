<script setup lang="ts">
import { reactive, ref } from 'vue';
import type { FieldErrors } from 'voltis/client';
import type { ForgotPasswordInput } from '@modules/Users/Interface/Requests/ForgotPasswordInput';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { client } from '@shared/resources/client';

const form = reactive({ email: '' });
const fieldErrors = ref<FieldErrors<ForgotPasswordInput>>({});
const wasAskedFor = ref(false);
const problem = ref<string | null>(null);
const isSending = ref(false);

async function sendResetLink(): Promise<void>
{
    isSending.value = true;
    fieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<undefined, ForgotPasswordInput>('/action/users/password/reset-link', {
            email: form.email,
        });

        if (response.ok === false)
        {
            fieldErrors.value = response.error.fields;

            return;
        }

        // The server answers the same whether or not the address has an
        // account, so this page says the same too.
        wasAskedFor.value = true;
    }
    catch (sendError)
    {
        problem.value = 'We could not take that request just now. Try again.';
        console.error('The forgotten-password page could not post to /action/users/password/reset-link.', sendError);
    }
    finally
    {
        isSending.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Forgotten your password?</h1>

        <p v-if="wasAskedFor" class="notice">
            If that address has an account, we've emailed it a link to choose a new password. The link works for a
            few minutes. Check your spam folder too.
        </p>

        <form v-else @submit.prevent="sendResetLink">
            <p class="muted">Enter your email address and we'll send you a link to choose a new password.</p>
            <label class="field">
                <span class="field-label">Email address</span>
                <input v-model="form.email" type="email" name="email" autocomplete="username">
                <span v-for="message in fieldErrors.email" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isSending">Email me a link</button>
        </form>

        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.signIn">Back to sign in</RouterLink>
        </p>
    </main>
</template>
