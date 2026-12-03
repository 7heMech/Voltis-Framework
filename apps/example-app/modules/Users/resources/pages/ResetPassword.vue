<script setup lang="ts">
import NewPasswordForm from '@modules/Users/resources/components/NewPasswordForm.vue';

// The page the link in a password reset email opens.
</script>

<template>
    <NewPasswordForm
        title="Choose a new password"
        explanation="Setting a new password replaces your old one, and signs you out on every device."
        done-message="Your password has been changed. Sign in with the new one."
    />
</template>
