# Staging mail through Resend

How to make a deployed non-production environment deliver mail without writing to real users. No secret values or personal addresses belong in this file.

## How the app sends

| Piece | Owner |
|---|---|
| Single send path | `lib/mail/resend-client.ts` |
| Sender | `RESEND_DIGEST_FROM_EMAIL`, default in `lib/env.ts` |
| API key | `RESEND_API_KEY`, one entry per Vercel environment |
| Recipient gate on preview deployments | `RESEND_RECIPIENT_ALLOWLIST`, read by `lib/mail/recipient-gate.ts` |

The default sender is Resend's test sender, which only delivers to the address of the Resend account. A `403 validation_error` in the Resend logs means the sender variable is missing or its domain is not verified.

## The recipient gate

On Vercel preview deployments (the `staging` custom environment included) a send goes out only when the recipient is listed. The value is a comma-separated list of exact addresses (`name@domain`) or whole domains (`@domain`). An unset or empty list blocks every recipient. Production and local development are not filtered.

A blocked send returns `recipient_not_allowed`. A digest run records it as a failed row in `notification_digest_log`.

## Set it up

1. Read only: `resend domains list` (is a domain already verified with sending enabled?), `resend logs list` (does this account receive the app's requests?), `vercel env ls` (names and scopes).
2. Reuse a verified domain when there is one. A new domain needs only new DNS records on a dedicated subdomain: DKIM (`resend._domainkey.<sub>`) plus the MX and SPF TXT on `send.<sub>`. Copy the values from the Resend domain page and never edit existing records. Check the plan's domain and email quotas first; the quota is shared by everything in the account.
3. Confirm the code with the recipient gate is deployed on the target environment before adding the sender.
4. Add both variables on the `staging` scope only: `vercel env add RESEND_RECIPIENT_ALLOWLIST staging`, then `vercel env add RESEND_DIGEST_FROM_EMAIL staging` with a value such as `Bunkai Staging <bunkai-staging@<verified-domain>>`. List only test mailboxes and the account owner.
5. Redeploy `staging`. Variable changes reach new deployments only.

## Verify at the destination

1. Trigger one mail to a listed test mailbox, for example by cancelling the Cloud subscription of a test workspace whose only owner is that mailbox.
2. `resend emails list` shows it from the new sender with `last_event: delivered`.
3. `resend logs list` shows no new `403` from the app.

The daily digest has no schedule outside production. Triggering it by hand on `staging` claims rows in the shared `notification_digest_log` for every candidate, blocked ones included.
