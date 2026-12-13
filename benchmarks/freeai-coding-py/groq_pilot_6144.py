"""Versioned GPT-OSS 6144-token pilot with explicit quota-window checkpoints."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable


PROTOCOL_ID = "freeai-coding-py-groq-gpt-oss/2.0.0"
MAX_COMPLETION_TOKENS = 6144
RESERVED_INPUT_TOKENS = 1536
RESERVED_TOKENS_PER_REQUEST = RESERVED_INPUT_TOKENS + MAX_COMPLETION_TOKENS
MAX_REQUESTS_TOTAL = 84
MAX_REQUESTS_PER_MODEL = 42
MAX_RETRIES_PER_TASK = 1
MAX_REQUESTS_PER_TASK = 1 + MAX_RETRIES_PER_TASK
FREE_PLAN_TPD = 200_000
FREE_PLAN_TPM = 8_000
MAX_REQUESTS_PER_CONFIRMED_WINDOW = 25
SAFETY_MARGIN_TOKENS = RESERVED_TOKENS_PER_REQUEST
WINDOW_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}\Z")
SOURCE_COMMIT_PATTERN = re.compile(r"[0-9a-f]{40}\Z")
WINDOW_LEDGER_SCHEMA = "freeai-groq-quota-window-ledger/1"
WINDOW_POLICY_ID = "manual-console-confirmation-one-request-margin/1"
DEFAULT_RESULT_FILENAME = "groq-gpt-oss-6144-pilot-v2.json"
FOCUSED_MODEL_IDS = ("openai/gpt-oss-20b", "openai/gpt-oss-120b")
PROTOCOL_INPUT_PATHS = (
    "benchmarks/freeai-coding-py/groq_pilot_6144.py",
    "benchmarks/freeai-coding-py/run_groq_pilot_6144.ps1",
    "benchmarks/freeai-coding-py/groq_pilot.py",
    "benchmarks/freeai-coding-py/runner.py",
    "benchmarks/freeai-coding-py/scoring.py",
    "benchmarks/freeai-coding-py/suite.py",
    "benchmarks/freeai-coding-py/sandbox.py",
)
PROTOCOL_IMPLEMENTATION_FILES = (
    "groq_pilot_6144.py",
    "groq_pilot.py",
    "runner.py",
    "scoring.py",
    "suite.py",
    "sandbox.py",
)


def _load_engine():
    name = "_freeai_groq_pilot_6144_engine"
    script = Path(__file__).with_name("groq_pilot.py")
    spec = importlib.util.spec_from_file_location(name, script)
    if spec is None or spec.loader is None:
        raise RuntimeError("The shared Groq pilot engine could not be loaded.")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


engine = _load_engine()
engine.PROTOCOL_ID = PROTOCOL_ID
engine.MAX_COMPLETION_TOKENS = MAX_COMPLETION_TOKENS
engine.RESERVED_INPUT_TOKENS = RESERVED_INPUT_TOKENS
engine.RESERVED_TOKENS_PER_REQUEST = RESERVED_TOKENS_PER_REQUEST
engine.MAX_REQUESTS_TOTAL = MAX_REQUESTS_TOTAL
engine.MAX_REQUESTS_PER_MODEL = MAX_REQUESTS_PER_MODEL
engine.MAX_RETRIES_PER_TASK = MAX_RETRIES_PER_TASK
engine.MAX_REQUESTS_PER_TASK = MAX_REQUESTS_PER_TASK

_original_protocol = engine._protocol
_original_new_state = engine._new_state
_original_validate_state = engine._validate_state
_original_load_or_create_state = engine._load_or_create_state
_original_reserve_request = engine._reserve_request
_original_run_task_request = engine._run_task_request
_original_route_artifact = engine._route_artifact
_original_artifact = engine._artifact

_WINDOW_CONTEXT: dict[str, Any] | None = None


def _window_request_limit(confirmed_prior_tokens: int) -> int:
    if (
        not isinstance(confirmed_prior_tokens, int)
        or isinstance(confirmed_prior_tokens, bool)
        or not 0 <= confirmed_prior_tokens <= FREE_PLAN_TPD
    ):
        raise ValueError("Confirmed prior tokens must be an integer from 0 to 200000.")
    safe_tokens = FREE_PLAN_TPD - SAFETY_MARGIN_TOKENS - confirmed_prior_tokens
    return min(
        MAX_REQUESTS_PER_CONFIRMED_WINDOW,
        max(0, safe_tokens // RESERVED_TOKENS_PER_REQUEST),
    )


def _verify_source_commit(repo_root: Path, declared_commit: str) -> None:
    if not SOURCE_COMMIT_PATTERN.fullmatch(declared_commit):
        raise ValueError("The source commit must be a full lowercase Git ID.")
    completed = subprocess.run(
        ["git", "-C", str(repo_root.resolve(strict=True)), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0 or completed.stdout.strip() != declared_commit:
        raise ValueError("The source commit does not match the checked-out HEAD.")


def _verify_clean_protocol_inputs(repo_root: Path) -> None:
    completed = subprocess.run(
        [
            "git",
            "-C",
            str(repo_root.resolve(strict=True)),
            "status",
            "--porcelain",
            "--",
            *PROTOCOL_INPUT_PATHS,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0 or completed.stdout.strip():
        raise ValueError("Protocol inputs must be committed and unchanged.")


def _validate_window_inputs(
    window_id: str,
    confirmed_prior_tokens: int,
    *,
    confirm_window_available: bool,
    confirm_new_window: bool,
) -> dict[str, Any]:
    if not isinstance(window_id, str) or not WINDOW_ID_PATTERN.fullmatch(window_id):
        raise ValueError("Quota-window ID must be a short, safe identifier.")
    limit = _window_request_limit(confirmed_prior_tokens)
    if not confirm_window_available:
        raise ValueError(
            "Confirm the current Groq Console headroom before using a quota window."
        )
    return {
        "window_id": window_id,
        "confirmed_prior_tokens": confirmed_prior_tokens,
        "request_limit": limit,
        "confirm_new_window": bool(confirm_new_window),
    }


def _protocol(image: str, image_id: str, max_requests_total: int) -> dict[str, Any]:
    protocol = _original_protocol(image, image_id, max_requests_total)
    protocol["protocol_id"] = PROTOCOL_ID
    protocol["model_settings"]["max_completion_tokens"] = MAX_COMPLETION_TOKENS
    protocol["limits"]["reserved_input_tokens_per_request"] = RESERVED_INPUT_TOKENS
    protocol["limits"]["reserved_completion_tokens_per_request"] = (
        MAX_COMPLETION_TOKENS
    )
    protocol["limits"]["reserved_tokens_per_request"] = RESERVED_TOKENS_PER_REQUEST
    protocol["limits"]["max_reserved_tokens_per_model"] = (
        MAX_REQUESTS_PER_MODEL * RESERVED_TOKENS_PER_REQUEST
    )
    protocol["quota_window_policy"] = {
        "policy_id": WINDOW_POLICY_ID,
        "tokens_per_day_limit": FREE_PLAN_TPD,
        "tokens_per_minute_limit": FREE_PLAN_TPM,
        "reserved_tokens_per_request": RESERVED_TOKENS_PER_REQUEST,
        "safety_margin_tokens_per_confirmed_window": SAFETY_MARGIN_TOKENS,
        "maximum_requests_per_confirmed_window": MAX_REQUESTS_PER_CONFIRMED_WINDOW,
        "window_reset_semantics": (
            "not documented by the provider; never infer a reset from local time"
        ),
        "resume_rule": (
            "require an operator to confirm current Console headroom; use a new "
            "unique window ID only after the Console confirms a fresh quota window"
        ),
        "accounting_scope": "conservative shared organization budget across both routes",
    }
    protocol["groq_docs_checked"] = "2026-12-13"
    protocol["implementation_sha256"] = {
        filename: hashlib.sha256(
            Path(__file__).with_name(filename).read_bytes()
        ).hexdigest()
        for filename in PROTOCOL_IMPLEMENTATION_FILES
    }
    return protocol


def _new_state(protocol: dict[str, Any]) -> dict[str, Any]:
    state = _original_new_state(protocol)
    state["quota_window_accounting"] = {
        "schema_version": WINDOW_LEDGER_SCHEMA,
        "policy_id": WINDOW_POLICY_ID,
        "active_window_id": None,
        "windows": [],
    }
    return state


def _request_records(state: dict[str, Any]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for model_state in state["models"].values():
        for attempt in model_state["attempts"]:
            for task_state in attempt["tasks"].values():
                records.extend(task_state["requests"])
    return records


def _focused_requests_remaining(state: dict[str, Any] | None) -> int:
    if state is None:
        return 2
    task_id = "validate_config"
    first_task = state["models"][FOCUSED_MODEL_IDS[0]]["attempts"][0]["tasks"][
        task_id
    ]
    if first_task["requests"] and not isinstance(first_task.get("code"), str):
        # The 20B-first probe is single-shot. An invalid or ambiguous first
        # response ends the diagnostic without spending the 120B slot.
        return 0
    remaining = 0
    for model_id in FOCUSED_MODEL_IDS:
        task_state = state["models"][model_id]["attempts"][0]["tasks"][task_id]
        if not isinstance(task_state.get("code"), str) and not task_state["requests"]:
            remaining += 1
    return remaining


def _validate_window_ledger(state: dict[str, Any]) -> None:
    accounting = state.get("quota_window_accounting")
    if not isinstance(accounting, dict) or (
        accounting.get("schema_version") != WINDOW_LEDGER_SCHEMA
        or accounting.get("policy_id") != WINDOW_POLICY_ID
    ):
        raise ValueError("The confirmed quota-window ledger is invalid.")
    windows = accounting.get("windows")
    if not isinstance(windows, list):
        raise ValueError("The confirmed quota-window history is invalid.")
    by_id: dict[str, dict[str, Any]] = {}
    for window in windows:
        if not isinstance(window, dict):
            raise ValueError("The confirmed quota-window entry is invalid.")
        window_id = window.get("window_id")
        prior = window.get("confirmed_prior_tokens")
        if (
            not isinstance(window_id, str)
            or not WINDOW_ID_PATTERN.fullmatch(window_id)
            or window_id in by_id
            or _window_request_limit(prior) != window.get("request_limit")
            or not isinstance(window.get("request_limit"), int)
            or isinstance(window.get("request_limit"), bool)
            or not isinstance(window.get("confirmed_at"), str)
        ):
            raise ValueError("The confirmed quota-window entry is invalid.")
        for field in ("requests_reserved", "tokens_reserved"):
            value = window.get(field)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                raise ValueError("The confirmed quota-window usage is invalid.")
        if (
            window["requests_reserved"] > window["request_limit"]
            or window["tokens_reserved"]
            != window["requests_reserved"] * RESERVED_TOKENS_PER_REQUEST
        ):
            raise ValueError("The confirmed quota-window cap was exceeded.")
        by_id[window_id] = window

    active_id = accounting.get("active_window_id")
    if active_id is not None and active_id not in by_id:
        raise ValueError("The active quota-window ID is not in the ledger.")
    observed: dict[str, int] = {window_id: 0 for window_id in by_id}
    for record in _request_records(state):
        window_id = record.get("quota_window_id")
        if window_id not in by_id:
            raise ValueError("A request reservation has no confirmed quota window.")
        if record.get("reserved_tokens") != RESERVED_TOKENS_PER_REQUEST:
            raise ValueError("A request reservation has an invalid token bound.")
        observed[window_id] += 1
    for window_id, window in by_id.items():
        if observed[window_id] != window["requests_reserved"]:
            raise ValueError("Quota-window usage does not match durable reservations.")


def _validate_state(state: dict[str, Any], protocol: dict[str, Any]) -> None:
    _original_validate_state(state, protocol)
    _validate_window_ledger(state)


def _activate_window(
    state: dict[str, Any],
    context: dict[str, Any],
) -> None:
    accounting = state["quota_window_accounting"]
    window_id = context["window_id"]
    prior_tokens = context["confirmed_prior_tokens"]
    windows = accounting["windows"]
    existing = next(
        (window for window in windows if window["window_id"] == window_id),
        None,
    )
    active_id = accounting["active_window_id"]

    if existing is not None:
        if active_id != window_id:
            raise ValueError(
                "A closed quota-window ID cannot be reused after switching windows."
            )
        if existing["confirmed_prior_tokens"] != prior_tokens:
            raise ValueError(
                "Prior-token confirmation cannot change within a quota window."
            )
        return

    if active_id is not None and not context["confirm_new_window"]:
        raise ValueError(
            "A new unique quota-window ID needs explicit Console confirmation."
        )
    if active_id is None and windows:
        raise ValueError("Quota-window history has no active window.")
    if active_id is not None:
        previous = next(
            window for window in windows if window["window_id"] == active_id
        )
        if (
            previous["requests_reserved"] < previous["request_limit"]
            and not _has_provider_quota_stop(state, active_id)
        ):
            raise ValueError(
                "Do not switch quota windows while the current window has budget left."
            )

    new_window = {
        "window_id": window_id,
        "confirmed_at": datetime.now(timezone.utc).isoformat(),
        "confirmed_prior_tokens": prior_tokens,
        "request_limit": _window_request_limit(prior_tokens),
        "requests_reserved": 0,
        "tokens_reserved": 0,
    }
    windows.append(new_window)
    accounting["active_window_id"] = window_id

    # Resume quota-paused tasks only after the operator confirms a different,
    # fresh Console window. Ambiguous in-flight requests stay unresolved.
    for model_state in state["models"].values():
        for attempt in model_state["attempts"]:
            for task_state in attempt["tasks"].values():
                if task_state.get("status") != "quota_exhausted":
                    continue
                requests = task_state["requests"]
                last_status = requests[-1].get("status") if requests else None
                was_window_pause = task_state.get("quota_pause_window_id") is not None
                if (
                    (was_window_pause or last_status == "quota_exhausted")
                    and len(requests) < MAX_REQUESTS_PER_TASK
                ):
                    task_state["status"] = "pending"
                    task_state.pop("quota_pause_window_id", None)


def _load_or_create_state(
    output_path: Path,
    protocol: dict[str, Any],
) -> tuple[dict[str, Any], Path]:
    state, state_path = _original_load_or_create_state(output_path, protocol)
    if _WINDOW_CONTEXT is None:
        raise ValueError("No operator-confirmed quota window was supplied.")
    _activate_window(state, _WINDOW_CONTEXT)
    _validate_state(state, protocol)
    return state, state_path


def _active_window(state: dict[str, Any]) -> dict[str, Any]:
    accounting = state["quota_window_accounting"]
    active_id = accounting.get("active_window_id")
    window = next(
        (
            item
            for item in accounting["windows"]
            if item["window_id"] == active_id
        ),
        None,
    )
    if window is None:
        raise ValueError("The active confirmed quota window is missing.")
    return window


def _has_provider_quota_stop(
    state: dict[str, Any],
    window_id: str,
) -> bool:
    for model_state in state["models"].values():
        for attempt in model_state["attempts"]:
            for task_state in attempt["tasks"].values():
                requests = task_state["requests"]
                if (
                    task_state.get("status") == "quota_exhausted"
                    and task_state.get("quota_pause_window_id") is None
                    and requests
                    and requests[-1].get("status") == "quota_exhausted"
                    and requests[-1].get("quota_window_id") == window_id
                ):
                    return True
    return False


def _reserve_request(
    state: dict[str, Any],
    model_id: str,
    task_state: dict[str, Any],
    *,
    max_requests_total: int,
    clock: Callable[[], float],
    sleeper: Callable[[float], None],
    checkpoint: Callable[[], None],
) -> dict[str, Any] | None:
    window = _active_window(state)
    if window["requests_reserved"] >= window["request_limit"]:
        return None

    def checkpoint_with_window_reservation() -> None:
        request = task_state["requests"][-1]
        if request.get("quota_window_id") is not None:
            raise ValueError("A request was already attached to a quota window.")
        request["quota_window_id"] = window["window_id"]
        window["requests_reserved"] += 1
        window["tokens_reserved"] += RESERVED_TOKENS_PER_REQUEST
        checkpoint()

    return _original_reserve_request(
        state=state,
        model_id=model_id,
        task_state=task_state,
        max_requests_total=max_requests_total,
        clock=clock,
        sleeper=sleeper,
        checkpoint=checkpoint_with_window_reservation,
    )


def _run_task_request(**kwargs: Any) -> str:
    state = kwargs["state"]
    task_state = kwargs["task_state"]
    window = _active_window(state)
    if window["requests_reserved"] >= window["request_limit"]:
        task_state["status"] = "quota_exhausted"
        task_state["quota_pause_window_id"] = window["window_id"]
        engine._checkpoint(kwargs["state_path"], kwargs["output_path"], state)
        return "quota_exhausted"

    result = _original_run_task_request(**kwargs)
    if result == "request_cap_reached" and (
        window["requests_reserved"] >= window["request_limit"]
    ):
        task_state["status"] = "quota_exhausted"
        task_state["quota_pause_window_id"] = window["window_id"]
        engine._checkpoint(kwargs["state_path"], kwargs["output_path"], state)
        return "quota_exhausted"
    return result


def _route_artifact(
    model_id: str,
    model_state: dict[str, Any],
) -> dict[str, Any]:
    artifact = _original_route_artifact(model_id, model_state)
    raw_attempts = {
        attempt["attempt"]: attempt for attempt in model_state["attempts"]
    }
    for attempt_artifact in artifact["attempts"]:
        raw_attempt = raw_attempts[attempt_artifact["attempt"]]
        for task_id, task_artifact in attempt_artifact["tasks"].items():
            raw_requests = raw_attempt["tasks"][task_id]["requests"]
            for request_artifact, request in zip(
                task_artifact["requests"],
                raw_requests,
                strict=True,
            ):
                request_artifact["quota_window_id"] = request["quota_window_id"]
    return artifact


def _artifact(state: dict[str, Any]) -> dict[str, Any]:
    artifact = _original_artifact(state)
    artifact["quota_window_accounting"] = state["quota_window_accounting"]
    return artifact


engine._protocol = _protocol
engine._new_state = _new_state
engine._validate_state = _validate_state
engine._load_or_create_state = _load_or_create_state
engine._reserve_request = _reserve_request
engine._run_task_request = _run_task_request
engine._route_artifact = _route_artifact
engine._artifact = _artifact


def _validate_paths(output: Path, repo_root: Path) -> tuple[Path, Path]:
    output = output.resolve(strict=False)
    repo_root = repo_root.resolve(strict=True)
    if not output.parent.is_dir():
        raise ValueError("The result directory must already exist.")
    if output == repo_root or repo_root in output.parents:
        raise ValueError("Result files must be outside the repository.")
    state_path = engine._state_path(output)
    for path in (output, state_path):
        if path.is_symlink():
            raise ValueError("Result and state paths must not be symlinks.")
    temporary_paths = (
        output.with_name(output.name + ".tmp"),
        state_path.with_name(state_path.name + ".tmp"),
    )
    if any(path.exists() or path.is_symlink() for path in temporary_paths):
        raise ValueError("A result or state temporary path is already in use.")
    work_directory = output.with_name(f"{output.stem}-work")
    if output.exists() != state_path.exists():
        raise ValueError(
            "A result and its resumable state must both exist, or both be absent."
        )
    if output.exists() and (not output.is_file() or not state_path.is_file()):
        raise ValueError("Result and state paths must be regular files.")
    if not state_path.exists() and work_directory.exists():
        raise ValueError("A previous work directory exists without resumable state.")
    return output, state_path


def _validate_native_curl() -> str:
    curl = shutil.which("curl.exe")
    if not curl:
        raise ValueError("Native Windows curl.exe is unavailable.")
    completed = subprocess.run(
        [curl, "--version"],
        capture_output=True,
        text=True,
        check=False,
    )
    first_line = completed.stdout.splitlines()[0] if completed.stdout else ""
    if (
        completed.returncode != 0
        or not first_line.startswith("curl ")
        or "(Windows)" not in first_line
    ):
        raise ValueError("Native Windows curl.exe preflight failed.")
    return first_line


def _inspect_existing_state(
    state_path: Path,
    output_path: Path,
    protocol: dict[str, Any],
) -> dict[str, Any] | None:
    if not state_path.exists():
        return None
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError("The resumable state file is unreadable.") from error
    if not isinstance(state, dict):
        raise ValueError("The resumable state file is malformed.")
    _validate_state(state, protocol)
    try:
        artifact = json.loads(output_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError("The sanitized result artifact is unreadable.") from error
    if (
        not isinstance(artifact, dict)
        or artifact.get("schema_version") != "freeai-groq-coding-pilot-results/1"
        or artifact.get("protocol") != protocol
    ):
        raise ValueError("The sanitized result artifact does not match this protocol.")
    return state


def preflight(
    *,
    output: Path,
    repo_root: Path,
    source_commit: str,
    image: str,
    quota_window_id: str,
    confirmed_prior_tokens: int,
    confirm_window_available: bool,
    confirm_new_window: bool,
    required_requests: int = 1,
    focused_check: bool = False,
    docker_binary: str = "docker",
    require_windows_curl: bool = True,
) -> dict[str, Any]:
    if not SOURCE_COMMIT_PATTERN.fullmatch(source_commit):
        raise ValueError("The source commit must be a full lowercase Git ID.")
    _verify_source_commit(repo_root, source_commit)
    _verify_clean_protocol_inputs(repo_root)
    context = _validate_window_inputs(
        quota_window_id,
        confirmed_prior_tokens,
        confirm_window_available=confirm_window_available,
        confirm_new_window=confirm_new_window,
    )
    if (
        not isinstance(required_requests, int)
        or isinstance(required_requests, bool)
        or required_requests not in (1, 2)
    ):
        raise ValueError("A preflight may require one or two request slots.")
    if not isinstance(focused_check, bool) or (
        focused_check and required_requests != 2
    ):
        raise ValueError("The focused check requires a two-request mode cap.")
    output, state_path = _validate_paths(output, repo_root)
    image_id = engine.runner.ensure_image_available(image, docker_binary)
    protocol = _protocol(image, image_id, MAX_REQUESTS_TOTAL)
    state = _inspect_existing_state(state_path, output, protocol)

    if state is None:
        if output.exists():
            raise ValueError("A result without resumable state cannot be resumed.")
        current_window = None
    else:
        accounting = state["quota_window_accounting"]
        active_id = accounting["active_window_id"]
        current_window = next(
            (
                window
                for window in accounting["windows"]
                if window["window_id"] == quota_window_id
            ),
            None,
        )
        if current_window is not None:
            if active_id != quota_window_id:
                raise ValueError("A previously closed quota window cannot be reused.")
            if current_window["confirmed_prior_tokens"] != confirmed_prior_tokens:
                raise ValueError(
                    "Prior-token confirmation cannot change within a quota window."
                )
        else:
            if not confirm_new_window:
                raise ValueError(
                    "A new unique quota-window ID needs explicit confirmation."
                )
            if any(
                window["window_id"] == quota_window_id
                for window in accounting["windows"]
            ):
                raise ValueError("The quota-window ID has already been used.")
            previous = next(
                (
                    window
                    for window in accounting["windows"]
                    if window["window_id"] == active_id
                ),
                None,
            )
            if (
                previous is not None
                and previous["requests_reserved"] < previous["request_limit"]
                and not _has_provider_quota_stop(
                    state,
                    previous["window_id"],
                )
            ):
                raise ValueError(
                    "The active quota window still has budget; do not switch IDs."
                )

    limit = (
        current_window["request_limit"]
        if current_window is not None
        else context["request_limit"]
    )
    used = current_window["requests_reserved"] if current_window is not None else 0
    remaining = max(0, limit - used)
    requests_needed = (
        _focused_requests_remaining(state) if focused_check else required_requests
    )
    focused_check_complete = focused_check and requests_needed == 0
    provider_quota_paused = (
        current_window is not None
        and _has_provider_quota_stop(state, quota_window_id)
    )
    curl_version = _validate_native_curl() if require_windows_curl else None
    return {
        "offline_preflight": "PASS",
        "protocol_id": PROTOCOL_ID,
        "source_commit": source_commit,
        "model_ids": list(engine.MODEL_IDS),
        "max_completion_tokens": MAX_COMPLETION_TOKENS,
        "reserved_input_tokens": RESERVED_INPUT_TOKENS,
        "reserved_tokens_per_request": RESERVED_TOKENS_PER_REQUEST,
        "max_requests_total_including_retries": MAX_REQUESTS_TOTAL,
        "max_requests_per_model_including_retries": MAX_REQUESTS_PER_MODEL,
        "max_requests_per_task_including_retries": MAX_REQUESTS_PER_TASK,
        "quota_window_policy_id": WINDOW_POLICY_ID,
        "quota_window_id": quota_window_id,
        "confirmed_prior_tokens": confirmed_prior_tokens,
        "confirmed_window_request_limit": limit,
        "requests_reserved_in_window": used,
        "requests_remaining_in_window": remaining,
        "required_requests_for_mode": required_requests,
        "required_requests_remaining": requests_needed,
        "focused_check_complete": focused_check_complete,
        "ready_for_request": (
            not focused_check_complete
            and remaining >= requests_needed
            and not provider_quota_paused
        ),
        "pause_reason": (
            None
            if focused_check_complete
            else "provider_quota_exhausted"
            if provider_quota_paused
            else "insufficient_confirmed_window_budget"
            if remaining < requests_needed
            else None
        ),
        "native_curl": curl_version,
        "output_path": str(output),
        "state_path": str(state_path),
        "ranking_on_partial_coverage": "disabled",
        "network_calls": 0,
    }


def run_protocol(
    output: Path,
    *,
    image: str,
    quota_window_id: str,
    confirmed_prior_tokens: int,
    confirm_window_available: bool,
    confirm_new_window: bool,
    api_key: str,
    docker_binary: str = "docker",
    opener: Callable[..., Any] = engine.windows_curl_open,
    clock: Callable[[], float] = engine.time.time,
    sleeper: Callable[[float], None] = engine.time.sleep,
) -> dict[str, Any]:
    global _WINDOW_CONTEXT
    _WINDOW_CONTEXT = _validate_window_inputs(
        quota_window_id,
        confirmed_prior_tokens,
        confirm_window_available=confirm_window_available,
        confirm_new_window=confirm_new_window,
    )
    try:
        return engine.run_pilot(
            output,
            image=image,
            docker_binary=docker_binary,
            max_requests_total=MAX_REQUESTS_TOTAL,
            retry_failed=False,
            retry_interrupted=False,
            opener=opener,
            api_key_provider=lambda: api_key,
            clock=clock,
            sleeper=sleeper,
        )
    finally:
        _WINDOW_CONTEXT = None


def run_focused_check(
    output: Path,
    *,
    image: str,
    quota_window_id: str,
    confirmed_prior_tokens: int,
    confirm_window_available: bool,
    confirm_new_window: bool,
    api_key: str,
    docker_binary: str = "docker",
    opener: Callable[..., Any] = engine.windows_curl_open,
    clock: Callable[[], float] = engine.time.time,
    sleeper: Callable[[float], None] = engine.time.sleep,
) -> dict[str, Any]:
    """Run validate_config once per route; never retry this focused check."""
    context = _validate_window_inputs(
        quota_window_id,
        confirmed_prior_tokens,
        confirm_window_available=confirm_window_available,
        confirm_new_window=confirm_new_window,
    )
    output = output.resolve()
    engine.runner.validate_attempt_directory(output.parent)
    if not output.parent.is_dir():
        raise ValueError("The result directory must already exist.")
    lock_path = output.with_name(f"{output.stem}.lock")
    task = next((task for task in engine.TASKS if task.id == "validate_config"), None)
    if task is None:
        raise ValueError("The focused check task is unavailable.")
    calls_this_check = 0
    global _WINDOW_CONTEXT
    _WINDOW_CONTEXT = context
    try:
        with engine._pilot_lock(lock_path):
            image_id = engine.runner.ensure_image_available(image, docker_binary)
            protocol = _protocol(image, image_id, MAX_REQUESTS_TOTAL)
            state, state_path = engine._load_or_create_state(output, protocol)
            work_directory = output.with_name(f"{output.stem}-work")
            if not work_directory.exists():
                work_directory.mkdir(parents=True)
            engine.runner.validate_attempt_directory(work_directory)

            def save() -> None:
                engine._checkpoint(state_path, output, state)

            save()
            for model_id in FOCUSED_MODEL_IDS:
                if calls_this_check >= 2:
                    break
                attempt_state = state["models"][model_id]["attempts"][0]
                task_state = attempt_state["tasks"][task.id]
                requests = task_state["requests"]
                if isinstance(task_state.get("code"), str):
                    continue
                if requests:
                    if requests[-1].get("status") == "in_progress":
                        requests[-1]["status"] = "interrupted_unknown"
                        task_state["status"] = "interrupted_unknown"
                        save()
                    # A focused-check request is single-shot, including after
                    # a known failure. Full-protocol retries remain separately
                    # bounded by MAX_REQUESTS_PER_TASK.
                    if (
                        model_id == FOCUSED_MODEL_IDS[0]
                        and not isinstance(task_state.get("code"), str)
                    ):
                        break
                    continue

                request_record = engine._reserve_request(
                    state,
                    model_id,
                    task_state,
                    max_requests_total=MAX_REQUESTS_TOTAL,
                    clock=clock,
                    sleeper=sleeper,
                    checkpoint=save,
                )
                if request_record is None:
                    task_state["status"] = "quota_exhausted"
                    task_state["quota_pause_window_id"] = quota_window_id
                    save()
                    break
                calls_this_check += 1
                result = engine._completion_request(
                    model_id,
                    task.prompt,
                    api_key,
                    opener=opener,
                    now=clock(),
                )
                if result.status == "success" and (
                    (
                        result.prompt_tokens is not None
                        and result.prompt_tokens > RESERVED_INPUT_TOKENS
                    )
                    or (
                        result.completion_tokens is not None
                        and result.completion_tokens > MAX_COMPLETION_TOKENS
                    )
                ):
                    result = engine.ProviderResult(
                        "token_budget_violation",
                        http_status=result.http_status,
                        prompt_tokens=result.prompt_tokens,
                        completion_tokens=result.completion_tokens,
                    )
                engine._apply_provider_result(request_record, task_state, result)
                if result.retry_after_seconds is not None:
                    budget = state["request_budget"]
                    retry_not_before = clock() + result.retry_after_seconds
                    budget["next_request_not_before"] = max(
                        budget.get("next_request_not_before") or retry_not_before,
                        retry_not_before,
                    )
                save()

                if result.status == "success":
                    attempt_directory = engine._attempt_directory(
                        work_directory,
                        model_id,
                        attempt_state["attempt"],
                    )
                    source_path = engine._write_solution(
                        attempt_directory,
                        task.id,
                        task_state["code"],
                    )
                    sandbox_path = Path(engine.runner.__file__).with_name("sandbox.py")
                    try:
                        evaluation = engine.runner.evaluate_task(
                            task,
                            source_path,
                            sandbox_path,
                            image,
                            docker_binary,
                        )
                    except engine.runner.SandboxUnavailable:
                        evaluation = {
                            "public_passed": 0,
                            "public_total": 0,
                            "hidden_passed": 0,
                            "hidden_total": 0,
                            "sandbox_status": "unavailable",
                            "execution_failures": 0,
                        }
                    except (OSError, ValueError):
                        evaluation = {
                            "public_passed": 0,
                            "public_total": 0,
                            "hidden_passed": 0,
                            "hidden_total": 0,
                            "sandbox_status": "error",
                            "execution_failures": 1,
                        }
                    task_state["evaluation"] = evaluation
                    if evaluation["sandbox_status"] == "complete":
                        task_state["status"] = "evaluated"
                    attempt_state["task_results"][task.id] = evaluation
                    attempt_state["grading_status"] = "focused_partial"
                    save()
                if (
                    model_id == FOCUSED_MODEL_IDS[0]
                    and result.status != "success"
                ):
                    break
                if result.status in {
                    "quota_exhausted",
                    "authentication_failure",
                    "access_failure",
                    "route_failure",
                    "token_budget_violation",
                }:
                    break
            return engine._artifact(state)
    finally:
        _WINDOW_CONTEXT = None


def _read_api_key_stdin() -> str:
    raw = sys.stdin.buffer.readline(engine.MAX_API_KEY_STDIN_BYTES + 1)
    if not raw or len(raw) > engine.MAX_API_KEY_STDIN_BYTES:
        raise ValueError("Protected key input was not accepted.")
    raw = raw.rstrip(b"\r\n")
    if not raw or any(byte < 33 or byte > 126 for byte in raw):
        raise ValueError("Protected key input was not accepted.")
    return raw.decode("ascii")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-root", type=Path, required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--docker", default="docker")
    parser.add_argument("--quota-window-id", required=True)
    parser.add_argument("--confirmed-prior-tokens", type=int, required=True)
    parser.add_argument("--confirm-window-available", action="store_true")
    parser.add_argument("--confirm-new-window", action="store_true")
    parser.add_argument("--confirm-no-other-org-groq-traffic", action="store_true")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--preflight-only", action="store_true")
    mode.add_argument("--run", action="store_true")
    parser.add_argument("--focused-check", action="store_true")
    parser.add_argument("--api-key-stdin", action="store_true")
    args = parser.parse_args()
    os.environ.pop("GROQ_API_KEY", None)

    try:
        expected_output = Path.home() / "Documents" / DEFAULT_RESULT_FILENAME
        if args.output.resolve(strict=False) != expected_output.resolve(strict=False):
            raise ValueError(
                f"The versioned protocol uses its single canonical result path: "
                f"{expected_output}"
            )
        if not args.confirm_no_other_org_groq_traffic:
            raise ValueError(
                "Confirm there is no untracked organization Groq traffic."
            )
        check = preflight(
            output=args.output,
            repo_root=args.repo_root,
            source_commit=args.source_commit,
            image=args.image,
            quota_window_id=args.quota_window_id,
            confirmed_prior_tokens=args.confirmed_prior_tokens,
            confirm_window_available=args.confirm_window_available,
            confirm_new_window=args.confirm_new_window,
            required_requests=2 if args.focused_check else 1,
            focused_check=args.focused_check,
            docker_binary=args.docker,
            require_windows_curl=True,
        )
        if args.preflight_only:
            print(json.dumps(check, sort_keys=True))
            return 0
        if check["focused_check_complete"]:
            print("Focused check already has a durable outcome for both routes.")
            print(json.dumps(check, sort_keys=True))
            return 0
        if not args.api_key_stdin:
            raise ValueError("Protected stdin key handoff is required.")
        if not check["ready_for_request"]:
            print(
                "Quota window is exhausted; no key was read and no request was sent.",
                file=sys.stderr,
            )
            print(json.dumps(check, sort_keys=True))
            return 0
        key = _read_api_key_stdin()
        try:
            if args.focused_check:
                result = run_focused_check(
                    args.output,
                    image=args.image,
                    docker_binary=args.docker,
                    quota_window_id=args.quota_window_id,
                    confirmed_prior_tokens=args.confirmed_prior_tokens,
                    confirm_window_available=args.confirm_window_available,
                    confirm_new_window=args.confirm_new_window,
                    api_key=key,
                )
            else:
                result = run_protocol(
                    args.output,
                    image=args.image,
                    docker_binary=args.docker,
                    quota_window_id=args.quota_window_id,
                    confirmed_prior_tokens=args.confirmed_prior_tokens,
                    confirm_window_available=args.confirm_window_available,
                    confirm_new_window=args.confirm_new_window,
                    api_key=key,
                )
        finally:
            key = ""
        print(
            json.dumps(
                {
                    "result_artifact": str(args.output.resolve()),
                    "protocol_id": PROTOCOL_ID,
                    "request_accounting": result["request_accounting"],
                    "quota_window_accounting": result["quota_window_accounting"],
                    "ranking_status": result["ranking_status"],
                    "scores": [
                        {
                            "model_id": model["model_id"],
                            "status": model["score"]["status"],
                            "score_bps": model["score"]["score_bps"],
                        }
                        for model in result["models"]
                    ],
                },
                indent=2,
            )
        )
        return 0
    except (OSError, ValueError, engine.runner.SandboxUnavailable) as error:
        print(f"Groq GPT-OSS 6144 pilot stopped safely: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
