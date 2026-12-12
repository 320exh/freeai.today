# FreeAI.today Coding Benchmark — offline pilot

`freeai-coding-py/1.0.0` is an original, offline Python 3.12 pilot. It has 10
small coding tasks, fixed weights totaling 10,000 basis points, public examples,
and separate evaluation-only cases. A future route run uses three independently
sampled attempts per task. No model API client or live-inference command is
included.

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
- `openrouter__google/gemma-4-31b-it:free__openrouter`
- `openrouter__recursive/flint-v1.1:free__openrouter`

These are catalog identities only. Their presence does not assert live inference
success or a benchmark result.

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
