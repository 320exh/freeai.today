# Groq GPT-OSS 6,144-token benchmark protocol

- **Protocol:** `freeai-coding-py-groq-gpt-oss/2.0.0`
- **Status:** prepared; no benchmark inference was run for this protocol
- **Implementation:** `groq_pilot_6144.py` and `run_groq_pilot_6144.ps1`

## Scope and comparison

This is a new run, separate from the original pilot. It evaluates exactly these
Groq routes:

- `openai/gpt-oss-120b` (`openai/gpt-oss-120b__groq`)
- `openai/gpt-oss-20b` (`openai/gpt-oss-20b__groq`)

It uses the unchanged `freeai-coding-py` suite `1.0.0`: the same ten task
prompts, three attempts per route, grader cases, task weights, scoring, and
route ranking rules. Only the completion-token cap changes from 3,072 to 6,144.
Both routes use the same request settings: `n=1`, temperature 1, `top_p=1`,
`reasoning_effort=high`, `include_reasoning=false`, and strict JSON Schema with
the existing `{ "code": string }` shape. Response-format A/B is not part of
this protocol.

The 120B diagnostic established one successful `validate_config` response:
HTTP 200, strict-schema output validation passed, `finish_reason=stop`, and
3,156 completion tokens. It does not validate other tasks or the 20B route.
The old pilot artifact remains untouched and unranked:
`ranking_status=not_ranked_incomplete_or_noncomparable_runs`, with 30 prior
reservations. A new run must use a different output path and protocol ID.

## Transport, grading, and durable retry accounting

- Requests use the existing native Windows `curl.exe` transport with curl
  retries disabled. Authorization is supplied to curl over private stdin.
- The PowerShell launcher uses a masked key prompt and passes the key to native
  Python over stdin; it does not put the key in an argument or environment
  variable.
- Candidate code is run only by the existing pinned Python 3.12 Docker grader,
  with `--pull=never`, `--network=none`, read-only mounts, and the existing
  resource limits.
- Each request reserves 1,536 input + 6,144 completion = **7,680 tokens**.
  Reservation and quota-window ID are fsynced to the state file before send.
- A request can have one retry; every attempt counts toward the hard caps of
  84 total, 42 per model, and 2 per task. An interrupted `in_progress` entry
  becomes `interrupted_unknown` on resume and is never replayed automatically.
- All protocol windows resume the one canonical result/state pair,
  `Documents/groq-gpt-oss-6144-pilot-v2.json` and its adjacent state file. The
  launcher rejects alternate output paths so a second run cannot reset this
  protocol's durable window ledger.
- Generated code stays in the local work directory for grading/resume. Result
  artifacts contain sanitized usage/status/scoring data, not code, credentials,
  prompts, or raw provider error bodies. Partial runs remain unranked.

## Quota and pause/resume policy

Groq's [rate-limit documentation](https://console.groq.com/docs/rate-limits)
lists free-plan limits of 8,000 TPM and 200,000 TPD for each GPT-OSS route and
says rate limits apply at organization level. It documents reset headers for
RPD and TPM, but no TPD reset header or fixed TPD reset time. Therefore this
protocol does **not** infer a reset from UTC midnight, elapsed time, or a
`Retry-After` value.

To remain conservative even if the two model limits are pooled, the run uses a
single organization-wide window ledger. Before a run or resume, the operator
must confirm current headroom in Groq Console, enter the conservative prior
organization token bound for that window, and confirm no other organization
Groq traffic will compete with the run. A new, unique window ID is accepted
only with explicit confirmation of a fresh Console quota window. Reusing a
closed ID, changing its prior-token bound, or switching while local budget
remains is rejected. A provider quota-exhaustion response also pauses the run.

The window cap is the lesser of 25 requests and
`floor((200,000 - 7,680 safety margin - confirmed prior tokens) / 7,680)`.
Thus a clean confirmed window admits at most 25 reservations (192,000 tokens),
with one additional maximum request kept as margin. All retries and both
routes share this cap. An exhausted window pauses with its journal intact; it
does not sleep through an assumed reset, lose progress, or replay unresolved
requests. Resumption requires a fresh Console check and a new unique window ID.

The conservative bound already recorded for the 120B diagnostic is 173,568
tokens: 36 prior calls at 4,608 tokens each plus its 7,680-token reservation.
With that bound and no other organization usage, the new window formula permits
two requests, leaving 11,072 TPD after those reservations (including the
7,680-token safety margin), with 3,392 tokens beyond that margin. To admit the
proposed two-call check, the Console-confirmed prior bound must be at most
**176,960 tokens**; at that threshold the full 7,680-token margin is preserved.
Any other current-window organization activity, including 20B usage, must be
included in the Console-confirmed bound; if that reduces the budget below two
requests, the focused launcher pauses rather than lowering the cap.

The complete comparison needs at least 60 calls before retries (30 per model),
or 460,800 reserved tokens; the 84-call retry-inclusive hard ceiling is 645,120
tokens. Neither fits one 200,000-TPD window. With no prior use, the minimum
comparison therefore spans at least three confirmed quota windows, and the
84-call ceiling spans at least four. The current known prior bound can reduce
the first window to two new requests, so actual completion may need additional
windows.

## Smallest proposed live check; approval required

If approved, the launcher supports the smallest useful check with
`-FocusedCheck`: at most two one-shot requests, no retries:

1. `openai/gpt-oss-20b` first on `validate_config` at the 6,144 cap, using the
   existing strict schema and settings. If the response is not valid, stop
   without spending the second request.
2. Only after a valid 20B response, run `openai/gpt-oss-120b` once on the exact
   same task and settings. This task previously received a 400 in the old pilot
   and later passed once in the cap diagnostic; the earlier 400 was not proven
   to be a token-cap failure.

This check is diagnostic only, not a scored or ranked comparison. Its total
cap is **2 requests / 15,360 reserved tokens**, one request per route at most,
with **zero retries**. An invalid or ambiguous 20B result ends the check; an
ambiguous request remains unresolved and is not replayed. The focused check
uses the same durable state and window ledger as the full protocol; any valid
generated candidate is graded in the existing isolated container and the
partial result remains unranked.
Under the recorded 173,568-token prior bound, that leaves 11,072 tokens in the
200,000-TPD conservative bound. Proceed only if a fresh Console check confirms
that bound still covers all organization activity (including any 20B use) and
that both routes have the required headroom. No inference, key prompt, score
publication, merge, or deployment is authorized by this protocol itself.
