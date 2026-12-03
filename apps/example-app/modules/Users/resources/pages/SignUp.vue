<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { FieldErrors } from 'voltis/client';
import type { SignUpInput } from '@modules/Users/Interface/Requests/SignUpInput';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

const router = useRouter();

const form = reactive({ firstName: '', lastName: '', email: '', password: '', passwordConfirmation: '' });
const fieldErrors = ref<FieldErrors<SignUpInput>>({});
const problem = ref<string | null>(null);
const isSending = ref(false);

// A signed-in user has no use for this page.
if (auth.user !== null)
{
    void router.replace(usersPages.home);
}

async function signUp(): Promise<void>
{
    isSending.value = true;
    fieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<UserJson, SignUpInput>('/action/users/sign-up', {
            firstName: form.firstName,
            lastName: form.lastName,
            email: form.email,
            password: form.password,
            passwordConfirmation: form.passwordConfirmation,
        });

        if (response.ok === false)
        {
            fieldErrors.value = response.error.fields;

            return;
        }

        // The account is made and signed in, and a verification code has
        // just been asked for. The verify page is told so, and says what
        // became of the code's email. Verifying can be left for later.
        auth.setUser(response.data);

        await router.push({ path: usersPages.verifyEmail, state: { codeAskedForAt: Date.now() } });
    }
    catch (signUpError)
    {
        problem.value = 'We could not create your account just now. Try again.';
        console.error('The sign-up page could not post to /action/users/sign-up.', signUpError);
    }
    finally
    {
        isSending.value = false;
    }
}
</script>

<template>
    <main class="page">
        <h1>Create an account</h1>

        <form @submit.prevent="signUp">
            <label class="field">
                <span class="field-label">First name</span>
                <input v-model="form.firstName" type="text" name="firstName" autocomplete="given-name">
                <span v-for="message in fieldErrors.firstName" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Last name</span>
                <input v-model="form.lastName" type="text" name="lastName" autocomplete="family-name">
                <span v-for="message in fieldErrors.lastName" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Email address</span>
                <input v-model="form.email" type="email" name="email" autocomplete="username">
                <span v-for="message in fieldErrors.email" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Password</span>
                <input v-model="form.password" type="password" name="password" autocomplete="new-password">
                <span class="muted">At least 12 characters, with a number and a symbol.</span>
                <span v-for="message in fieldErrors.password" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Confirm password</span>
                <input v-model="form.passwordConfirmation" type="password" name="passwordConfirmation" autocomplete="new-password">
                <span v-for="message in fieldErrors.passwordConfirmation" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit" :disabled="isSending">Create account</button>
        </form>

        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.signIn">Already have an account? Sign in</RouterLink>
        </p>
    </main>
</template>
