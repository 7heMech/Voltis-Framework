<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { ImpersonationJson } from '@modules/Users/Interface/Resources/ImpersonationJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

// The line across the top of every page while an admin is signed in as
// another user: who is behind it, how long is left, and a way to stop.
//
// It counts down the time the server said was left, and reloads the page
// when that runs out. The framework ends the impersonation at the first
// request after its time limit, so the reloaded page shows the admin's own
// account, and never goes on showing the other user's.

const props = defineProps<{ impersonation: ImpersonationJson }>();

const router = useRouter();

const secondsLeft = ref(props.impersonation.secondsLeft);
const isStopping = ref(false);
const stopProblem = ref<string | null>(null);

let countdownTimer: ReturnType<typeof setInterval> | undefined;

const timeLeft = computed(() =>
{
    const minutes = Math.floor(secondsLeft.value / 60);
    const seconds = secondsLeft.value % 60;

    return `${minutes}:${String(seconds).padStart(2, '0')}`;
});

onMounted(() =>
{
    countdownTimer = setInterval(() =>
    {
        secondsLeft.value -= 1;

        if (secondsLeft.value <= 0)
        {
            clearInterval(countdownTimer);
            window.location.reload();
        }
    }, 1_000);
});

onUnmounted(() =>
{
    clearInterval(countdownTimer);
});

async function stop(): Promise<void>
{
    isStopping.value = true;
    stopProblem.value = null;

    try
    {
        await client.post('/action/admin/impersonation/stop');
        await auth.reload(client);
        await router.push(usersPages.adminUsers);
    }
    catch (stopError)
    {
        // Still signed in as the other user: the banner says so, and stays.
        stopProblem.value = 'We could not stop just now. Try again.';
        console.error('The banner could not post to /action/admin/impersonation/stop.', stopError);
    }
    finally
    {
        isStopping.value = false;
    }
}
</script>

<template>
    <p class="banner banner-strong">
        {{ impersonation.impersonator.firstName }} {{ impersonation.impersonator.lastName }} is signed in as
        <strong>{{ auth.user?.email }}</strong>. It ends in {{ timeLeft }}.
        <button class="banner-button" type="button" :disabled="isStopping" @click="stop">Stop</button>
        <span v-if="stopProblem" class="banner-problem">{{ stopProblem }}</span>
    </p>
</template>

<style scoped>
.banner-problem {
    margin-left: 0.5rem;
    font-weight: 600;
}

.banner-button {
    margin-left: 0.5rem;
    padding: 0.125rem 0.625rem;
    border: 1px solid currentColor;
    border-radius: 0.375rem;
    font: inherit;
    font-weight: 600;
    background: transparent;
    cursor: pointer;
}
</style>
