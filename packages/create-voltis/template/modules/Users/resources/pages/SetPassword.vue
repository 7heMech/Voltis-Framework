<script setup lang="ts">
import NewPasswordForm from '@modules/Users/resources/components/NewPasswordForm.vue';

// The page the link in a first-password email opens: an account was made
// for the person, with no password, and here they choose one.
</script>

<template>
    <NewPasswordForm
        title="Choose your password"
        explanation="An account has been made for you. Choose the password you will sign in with."
        done-message="Your password is set. You can sign in now."
    />
</template>
