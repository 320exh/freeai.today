# FreeAI.today Coding Benchmark — offline pilot

`freeai-coding-py/1.0.0` is an original Python 3.12 benchmark with 10 coding
tasks, fixed weights totaling 10,000 basis points, public examples, and separate
evaluation-only cases. The default workflow remains offline. The separate
`groq_pilot.py` command is opt-in and makes live calls only when explicitly run
locally with `GROQ_API_KEY` set.

## Scoring

Each task earns its fixed weight in proportion to exact JSON-equality test
passes across its public and hidden cases. The 10 task weights are fixed in
`suite.py`; `score_bps` is rounded half-up to 1/100 of a percentage point.
The route score is the mean of three complete attempt scores. Routes with equal
displayed scores receive the same dense rank.

All 10 tasks and all expected case counts must be present for each attempt.
Missing results or sandbox infrastructure failures produce no score, not zero.
Code exceptions and timeouts are failed test cases. Authentication, rate-limit,
route, and transport failures are recorded separately and never converted into
coding-score penalties. A route is identified by its exact FreeAI.today route
ID, provider ID, and provider model ID; results cannot be silently combined
across providers.

The offline runner records `access_status: "not_run"` because it has no API
client. A route score requires a separate successful-access record; offline
artifacts alone never imply that a provider route was reached.

## Candidate routes

`routes.json` records the initial pilot routes:

- `openai/gpt-oss-120b__groq`
- `openai/gpt-oss-20b__groq`
- `openrouter__google/gemma-4-31b-it:free__openrouter`
- `openrouter__recursive/flint-v1.1:free__openrouter`

These are catalog identities only. Their presence does not assert live inference
success or a benchmark result.

## Optional local Groq pilot

The pilot is deliberately restricted to the two exact Groq model IDs
`openai/gpt-oss-120b` and `openai/gpt-oss-20b`. It runs all 10 tasks with three
planned completion requests per model before any retries (30 total per model).
Groq settings are fixed at `n=1`, `reasoning_effort=high`,
`include_reasoning=false`, `temperature=1`, `top_p=1`, strict JSON-schema output,
and `max_completion_tokens=3072`. A response with `finish_reason=length`, provider
errors, rate limits, quota failures, and interrupted requests are recorded
separately from candidate-code test failures.

Before running, check Groq's [GPT-OSS 120B model page](https://console.groq.com/docs/model/openai/gpt-oss-120b),
[GPT-OSS 20B model page](https://console.groq.com/docs/model/openai/gpt-oss-20b),
[reasoning documentation](https://console.groq.com/docs/reasoning),
[structured-output documentation](https://console.groq.com/docs/structured-outputs),
and [rate-limit documentation](https://console.groq.com/docs/rate-limits).
They list both model IDs as active; the GPT-OSS API supports the settings used
above. As checked on 2026-12-12, Groq's Free Plan base limits are 30 requests per
minute, 1,000 requests per day, 8,000 tokens per minute, and 200,000 tokens per
day. Limits are organization-level and can vary; the account's Limits page is
authoritative. Check remaining quota for **both** models and avoid concurrent
Groq usage before starting.

The hard cap is 72 requests total, including retries, and 42 per model. The
protocol reserves 1,536 input tokens plus the full 3,072-token completion budget
for every request (4,608 tokens). Thus 42 calls reserve at most 193,536 tokens
per model, below the documented 200,000-token daily limit. This leaves only
6,464 tokens for other same-day usage on each model. Input size is checked
using UTF-8 byte length plus a formatting margin; reported prompt usage beyond
the reservation stops the pilot. Calls, including retries, start at least 65
seconds apart so the full per-request token reservation stays below the
documented TPM ceiling. These are local safety caps, not a claim that other
account usage has been reserved.

**Check the grader before spending any API quota.** The command checks that the
digest-pinned Python 3.12 image is already local before it reads
`GROQ_API_KEY` or sends a request. Candidate solutions run only in the existing
no-network, read-only Docker sandbox. The Docker subprocess environment is
sanitized so API-key/token/secret variables cannot be inherited by Docker or the
grader. Use a disposable local VM for an actual benchmark run.

Use the Windows-to-WSL launcher from PowerShell. It confirms that the pinned
image and native Windows `curl.exe` are available before opening the masked key
prompt:

```powershell
.\benchmarks\freeai-coding-py\run_groq_pilot_wsl.ps1 `
  -WslDistribution FreeAI-Groq-Pilot-20261212 `
  -Output (Join-Path $env:USERPROFILE 'Documents\groq-coding-pilot-results.json') `
  -MaxRequests 72 `
  -RetryFailed
```

The key travels over the launcher's private stdin pipe to the WSL pilot process,
then the authorization header is passed to native Windows `curl.exe` over a
second private stdin pipe. It is not put in an argument, environment variable,
log, or file. Curl disables user curlrc and proxies, verifies HTTPS certificates
by default, follows no redirects, and is configured for zero curl-level retries;
the pilot's existing pacing and retry accounting remain authoritative. Docker
grading still runs in the selected WSL2 distribution with the existing
no-network, read-only sandbox, and its environment removes credential-like
variables.
The selected WSL distribution must have Windows interop enabled; the launcher
checks that native `curl.exe` can actually start before showing the key prompt.
`-RetryFailed` is needed to spend the one remaining per-task request on the four
recorded 120B access failures when resuming the existing state.

The result directory must already exist and must be outside the repository.
The command creates `groq-coding-pilot-results.state.json` and
`groq-coding-pilot-results-work` next to the result, plus a sibling `.lock` file
to serialize runs. The state/work directory contains generated candidate code
for local resume, but not the key. Do not send those files for review.

If the process stops, re-enter the key with the same masked prompt and rerun the
same command/output path to resume. Completed task responses are not resent.
Ambiguous in-flight requests are not resent automatically; after checking the
provider/account state, `--retry-interrupted` explicitly spends another
request slot. `--retry-failed` retries earlier provider failures only when a
per-task and overall request slot remains. Quota failures stop the run instead
of being retried in a loop. The persisted request count reserves each call
before sending, so a crash cannot make the hard cap undercount.

Bring back only `groq-coding-pilot-results.json` for review. It contains the
exact suite/protocol fingerprint, request accounting, provider/grader statuses,
per-attempt evaluation results, scores, and any permitted ranking; it omits
candidate source, prompts, raw error bodies, and credentials. A model is scored
only with all 10 tasks and all three complete attempts. The two models are
ranked only if both finish under the same suite and protocol. Partial or
non-comparable runs remain unranked.
For provider errors, the sanitized request record may include only allowlisted
error type/code tokens and a syntax-validated correlation ID; messages and raw
response content are not retained in those diagnostics.

### Minimal response-format A/B validation

`groq_format_ab.py` is a separate, opt-in diagnostic, not a benchmark run. It
uses only the previously rejected `validate_config` task on
`openai/gpt-oss-120b`, with a hard cap of two requests:

1. The pilot's current strict JSON Schema response format.
2. JSON object mode (`{"type":"json_object"}`).

The system prompt, user prompt, messages, reasoning settings, token budget,
temperature, and all other request fields are identical; only `response_format`
changes. The existing system prompt already asks for a JSON object with one
string field named `code`. A 2xx response passes local output validation only
when its content parses as an object with exactly that one string field. The
diagnostic never runs the grader and never saves the generated code.

Every call is durably reserved in a new output file before the request starts.
An unresolved reservation consumes a slot and is never replayed or resumed
automatically. Calls are at least 65 seconds apart, with no retries. Stop on
401, 403, 429, any transport failure, any 5xx, and other non-200/non-400 status.
The artifact contains only task/model/variant identifiers, reservations,
sanitized HTTP status, a fixed error category, a validated correlation ID, and
the local output-validation result. It contains no prompt, response, generated
code, provider message, or credential. Keep the output outside this checkout
and use a fresh path for each separately authorized validation.

The earlier diagnostic's four HTTP responses remain separate and preserved.
Because its first process was interrupted, those artifacts cannot certify the
exact total number of requests sent; do not infer that total from the four saved
responses. This A/B diagnostic uses durable reservations so an interrupted
request consumes a slot and cannot be replayed automatically.

Run only after separately authorizing live requests and confirming quota:

```powershell
# Verify the launcher offline without opening a key prompt:
.\benchmarks\freeai-coding-py\run_groq_format_ab.ps1 `
  -PreflightOnly `
  -Output (Join-Path $env:USERPROFILE 'Documents\groq-format-ab-preflight.json')

# Live A/B check (requires separate authorization):
.\benchmarks\freeai-coding-py\run_groq_format_ab.ps1 `
  -Output (Join-Path $env:USERPROFILE 'Documents\groq-format-ab-validate-config.json')
```

The launcher verifies the source commit, output path, native Windows `curl.exe`,
and offline A/B invariants before opening a masked credential prompt. It passes
the credential to the local diagnostic over stdin; the diagnostic reuses the
pilot's native-curl transport.

A valid strict-schema failure followed by valid JSON-object success would
indicate that the response-format setting is relevant for this task, not prove a
general fix. The same fixed provider failure in both variants would point away
from strict-schema-only behavior. Two valid outputs mean the earlier errors did
not reproduce in this comparison; they are not “fixed.” Any failed local output
validation prevents claiming a format-mode success.

## Isolated execution

The runner has no network client and does not mount the FreeAI.today source tree,
credentials, or host environment into a container. Before evaluating any
solution, it requires a locally cached Python 3.12 image referenced by an
explicit `@sha256:` digest and invokes Docker with `--pull=never`,
`--network=none`, a read-only root filesystem, no added
capabilities, no-new-privileges, resource limits, and only read-only mounts for
the one solution file and a small input/output shim. One test input is sent at a
time; expected outputs and hidden cases stay on the host.

Candidate files must be in an existing directory outside the website checkout;
solution symlinks are rejected. Each candidate case gets a three-second
in-container timeout, while a longer outer timeout classifies a Docker startup
or daemon hang as infrastructure failure rather than a candidate failure. The
artifact records both the requested image digest and its resolved local image
ID. The pilot fails closed if Docker or that exact local image is unavailable.
For a real release, use an isolated disposable VM; container hardening is not a
claim that hostile code can never exploit the container runtime or kernel.

Example offline test command (does not execute generated code):

```powershell
python -m unittest discover -s benchmarks/freeai-coding-py -p "test_*.py"
```

To run generated code, prepare one `task-id.py` containing a `solve(data)`
function per task in an attempt directory, then use `runner.py` with a route
record from `routes.json` and an already-cached, digest-pinned Python 3.12
image. This executes code only in the isolated Docker container. Do not pass API
keys, mount a website checkout, or connect the container to a model endpoint.
Use `python benchmarks/freeai-coding-py/runner.py --help` for the exact CLI
flags. The attempt directory and solution files must be outside this checkout.

## Harness choice

Groq's [OpenBench](https://openbench.dev/) is MIT-licensed, provider-agnostic,
and supports both Groq and OpenRouter. It is a good fit for standard suites and
larger plugin-based evaluations. This pilot instead uses a small standalone
runner: the tasks are original, the output contract is tiny, and explicit route
attribution, failure separation, and a no-network sandbox are easier to audit
without bringing in OpenBench's broader benchmark/plugin stack. The pilot does
not depend on or copy OpenBench code.
