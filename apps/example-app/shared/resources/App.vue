<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import ImpersonationBanner from '@modules/Users/resources/components/ImpersonationBanner.vue';
import AuthSetup from '@modules/Users/resources/pages/AuthSetup.vue';
import { auth } from '@shared/resources/auth';

const route = useRoute();

// A page that uses sign-in shows the set-up steps in its place until
// sign-in is set up. Every other page opens as it is.
const showsSetupSteps = computed(() =>
{
    const usesAuth = route.meta.usesAuth === true || route.meta.requiresAuth === true || route.meta.requiresVerifiedEmail === true;

    return usesAuth && auth.needsSetup;
});

// A signed-in user whose email address is not verified is told so on every
// page but the one where they verify it. Reword or remove the line below
// to change that.
const showsUnverifiedEmailBanner = computed(() =>
{
    return auth.user !== null && auth.user.isEmailVerified === false && route.path !== usersPages.verifyEmail;
});
</script>

<template>
    <ImpersonationBanner v-if="auth.impersonation" :impersonation="auth.impersonation" />

    <p v-if="showsUnverifiedEmailBanner" class="banner">
        Your email address isn't verified.
        <RouterLink :to="usersPages.verifyEmail">Verify it</RouterLink>
    </p>

    <AuthSetup v-if="showsSetupSteps" />
    <RouterView v-else />
</template>
