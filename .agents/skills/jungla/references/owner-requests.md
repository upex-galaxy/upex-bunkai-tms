# Asking the owners (owner order, 2026-12-03)

Anything that needs an owner decision or action goes to the Aurora bot through Orca, not as a loose message in the Jungla channel: money, accounts, credentials, security risk, irreversible actions, the `staging` -> `main` promotion, vetoes with a deadline. The channel keeps the day's close, reports and failures; if something breaks, say it there too.

## Send

One decision per message, in Spanish, written for the owner:

```bash
orca orchestration send --to bot:Aurora --type question \
  --subject "Jungla · <what is decided, one line>" \
  --body-file <context, options, your recommendation, what you do with each answer and by when>
```

- Never send a secret. Keys are loaded by the owner where they belong.
- Aurora turns the message into an Orca item and answers with its number. Record it in `state.json` `ganks` as `{key, gank: "owner-pending", item, since, note}`.
- Check `orca bot item list --bot Aurora` first so a request is not opened twice.

## Read the answer

- Read it yourself: `orca bot item show <n>`. The approval is an answer shown as the owner's (Owner), equal to an approval in Slack.
- Aurora's summary alone is not enough. If you cannot read the item, say so and do not execute.
- No answer, no permission. An irreversible step still needs the owner to have accepted its consequence, so state it in the body.
- At Phase 0 and at each wake-up with an item open, read the open items.
