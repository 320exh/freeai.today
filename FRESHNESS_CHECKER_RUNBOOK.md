# Collector freshness checker runbook

The permanent checker is a read-only evaluator of collector history and freshness
evidence. It runs from `freeai-freshness-check.timer` every 15 minutes and sends
one Healthchecks signal for each of the four providers plus a checker heartbeat.
It does not write to the application database or run collectors.

## Verify the scheduled run

Check that the permanent timer is the only active freshness timer:

```bash
systemctl list-timers --all --no-pager | grep -Ei 'freshness|trial'
systemctl is-active freeai-freshness-check.timer
```

Review only the checker service's run summary and route outcomes:

```bash
journalctl -u freeai-freshness-check.service --since '30 minutes ago' --no-pager
```

The runner logs aggregate counts and route labels only. It deliberately omits
check-in values and exception details. Confirm the five check states in the
Healthchecks checks list without opening or copying their check-in addresses:

- `FreeAI.today — Google Gemini`
- `FreeAI.today — OpenRouter`
- `FreeAI.today — Groq`
- `FreeAI.today — SambaNova Cloud`
- `FreeAI.today — Checker Heartbeat`

## Disable or re-enable

Disable the permanent checker without affecting the collector or application:

```bash
sudo systemctl disable --now freeai-freshness-check.timer
```

Re-enable it after the reason for disabling has been resolved:

```bash
sudo systemctl enable --now freeai-freshness-check.timer
```

Do not start the service manually for routine verification. Wait for the next
normal timer tick and confirm the report summary and all five Healthchecks
updates.

## Rotate Healthchecks credentials

The service reads `/etc/freeai-freshness/healthchecks.json` through systemd's
credential mechanism. Keep the file owned by `root:root` with mode `0600`.
It contains five secret endpoint values keyed by `google`, `openrouter`,
`groq`, `sambanova`, and `heartbeat`.

Never print or log the credential file, place endpoint values in command
arguments, CI, chat, source control, or diagnostics, or include them in this
runbook. Create replacement checks with the same email routing and schedules,
securely update all five values, then wait for a normal tick. Retire the old
checks only after the replacements have all received a signal and show a recent
`Up` state. Deleting the old checks invalidates their endpoints.

Do not modify `freeai.timer`, the collector service, or the application as part
of checker maintenance.
