import { env } from 'voltis/config';

// TODO: finalise the mailer shape once the mail module lands.
// Declare the MAIL_* env vars in env.schema.ts when they become required.
export const mailConfig = {
    mailer: env<string>('MAIL_MAILER', 'smtp'),
    host: env<string>('MAIL_HOST', ''),
    port: env<number>('MAIL_PORT', 587),
    username: env<string>('MAIL_USERNAME', ''),
    password: env<string>('MAIL_PASSWORD', ''),
    fromAddress: env<string>('MAIL_FROM_ADDRESS', ''),
    fromName: env<string>('MAIL_FROM_NAME', ''),
};
