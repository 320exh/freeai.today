"""Opt-in, two-call response-format diagnostic for one Groq GPT-OSS task."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

import groq_pilot
from suite import TASKS

MODEL_ID = "openai/gpt-oss-120b"
TASK_ID = "validate_config"
VARIANTS = (
    ("strict_json_schema", "json_schema"),
    ("json_object", "json_object"),
)
MAX_REQUESTS = 2
STOP_HTTP_STATUSES = frozenset({401, 403, 429})
TERMINAL_ERROR_CATEGORIES = frozenset(
    {
        "authentication",
        "context_limit",
        "generation_failure",
        "invalid_request",
        "invalid_response",
        "not_found",
        "permission",
        "provider_error_other",
        "rate_limit",
        "schema_validation",
        "server_error",
        "transport_failure",
        "unsupported_parameter",
    }
)
OUTPUT_VALIDATION_VALUES = frozenset({"pass", "fail", "not_applicable"})
SOURCE_COMMIT_PATTERN = re.compile(r"[0-9a-f]{40}\Z")
FORBIDDEN_OUTPUT_NAMES = frozenset(
    {
        "groq-coding-pilot-results.json",
        "groq-coding-pilot-results.state.json",
        "groq-coding-pilot-results.lock",
        "groq-gpt-oss-120b-diagnostic-pr41-23484ef6.json",
        "groq-gpt-oss-120b-diagnostic-pr41-23484ef6-continuation.json",
    }
)


class UnresolvedReservationError(RuntimeError):
    """A reserved request has no saved result and must not be replayed."""


def _task_prompt() -> str:
    task = next((candidate for candidate in TASKS if candidate.id == TASK_ID), None)
    if task is None:
        raise ValueError("The response-format diagnostic task is unavailable.")
    return task.prompt


def _pair_payloads() -> tuple[dict[str, Any], dict[str, Any]]:
    prompt = _task_prompt()
    strict = groq_pilot._completion_payload(
        MODEL_ID,
        prompt,
        response_format_mode="json_schema",
    )
    json_object = groq_pilot._completion_payload(
        MODEL_ID,
        prompt,
        response_format_mode="json_object",
    )
    strict_without_format = dict(strict)
    object_without_format = dict(json_object)
    strict_without_format.pop("response_format")
    object_without_format.pop("response_format")
    if strict_without_format != object_without_format:
        raise ValueError("A/B requests differ outside response_format.")
    return strict, json_object


def _failed_generation_present(payload: Any) -> bool | None:
    """Search JSON keys only; never read or return a field's value."""
    stack: list[tuple[Any, int]] = [(payload, 0)]
    visited = 0
    while stack:
        value, depth = stack.pop()
        visited += 1
        if visited > 10_000 or depth > 32:
            return None
        if isinstance(value, dict):
            if "failed_generation" in value:
                return True
            stack.extend(
                (child, depth + 1)
                for child in value.values()
                if isinstance(child, (dict, list))
            )
        elif isinstance(value, list):
            stack.extend(
                (child, depth + 1)
                for child in value
                if isinstance(child, (dict, list))
            )
    return False


def _error_category(
    status: int,
    safe_error_type: str | None,
    safe_error_code: str | None,
    raw_body: bytes,
) -> str:
    """Classify provider error content in memory and return a fixed token."""
    payload: Any = None
    message = ""
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        error = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            message = error["message"].lower()
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
        pass

    failed_generation = _failed_generation_present(payload)
    if status == 401 or safe_error_type == "authentication_error":
        return "authentication"
    if status == 403 or safe_error_type == "permission_error":
        return "permission"
    if status == 429 or safe_error_type == "rate_limit_error":
        return "rate_limit"
    if status == 404 or safe_error_type == "not_found_error":
        return "not_found"
    if status >= 500 or safe_error_type == "server_error":
        return "server_error"
    if (
        safe_error_code == "unsupported_parameter"
        or "unsupported parameter" in message
        or "unrecognized parameter" in message
        or "parameter is not supported" in message
    ):
        return "unsupported_parameter"
    if (
        safe_error_code == "json_schema_validation_error"
        or "json schema" in message
        or "schema validation" in message
    ):
        return "schema_validation"
    if (
        failed_generation is True
        or "failed to generate" in message
        or "generation failed" in message
    ):
        return "generation_failure"
    if status == 400 or safe_error_type == "invalid_request_error":
        return "invalid_request"
    return "provider_error_other"


def _bounded_status(status: Any) -> int | None:
    if isinstance(status, int) and not isinstance(status, bool) and 100 <= status <= 599:
        return status
    return None


def _sanitize_error(
    status: int,
    headers: Any,
    body: bytes,
    api_key: str,
    now: float,
) -> dict[str, Any]:
    sanitized = groq_pilot._error_status(
        status,
        headers,
        body,
        now,
        api_key=api_key,
    )
    category = _error_category(
        status,
        sanitized.provider_error_type,
        sanitized.provider_error_code,
        body,
    )
    correlation_id = groq_pilot._validated_correlation_id(
        sanitized.correlation_id
    )
    return {
        "http_status": _bounded_status(status),
        "error_category": category,
        "correlation_id": (
            None
            if correlation_id is not None and api_key in correlation_id
            else correlation_id
        ),
        "output_validation": "not_applicable",
    }


def _validate_json_code_response(raw_body: bytes) -> tuple[bool, Any]:
    """Validate response shape while returning only parsed outer metadata."""
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        if not isinstance(payload, dict):
            return False, None
        choices = payload.get("choices")
        choice = choices[0] if isinstance(choices, list) and choices else None
        if not isinstance(choice, dict) or choice.get("finish_reason") != "stop":
            return False, payload
        message = choice.get("message")
        if not isinstance(message, dict) or message.get("refusal"):
            return False, payload
        content = message.get("content")
        if not isinstance(content, str):
            return False, payload
        decoded = json.loads(content)
        valid = (
            isinstance(decoded, dict)
            and set(decoded) == {"code"}
            and isinstance(decoded["code"], str)
        )
        return valid, payload
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, IndexError):
        return False, None


def _success_outcome(
    status: int,
    headers: Any,
    raw_body: bytes,
    api_key: str,
) -> dict[str, Any]:
    if len(raw_body) > groq_pilot.MAX_RESPONSE_BYTES:
        correlation_id = groq_pilot._validated_correlation_id(
            groq_pilot._response_correlation_id(headers, None)
        )
        if correlation_id is not None and api_key in correlation_id:
            correlation_id = None
        return {
            "http_status": _bounded_status(status),
            "error_category": "invalid_response",
            "correlation_id": correlation_id,
            "output_validation": "fail",
        }
    valid, payload = _validate_json_code_response(raw_body)
    correlation_id = groq_pilot._response_correlation_id(headers, payload)
    correlation_id = groq_pilot._validated_correlation_id(correlation_id)
    if correlation_id is not None and api_key in correlation_id:
        correlation_id = None
    return {
        "http_status": _bounded_status(status),
        "error_category": None if valid else "invalid_response",
        "correlation_id": correlation_id,
        "output_validation": "pass" if valid else "fail",
    }


def _send_one(
    mode: str,
    api_key: str,
    *,
    opener: Callable[..., Any],
    now: float,
) -> dict[str, Any]:
    prompt = _task_prompt()
    payload = groq_pilot._completion_payload(
        MODEL_ID,
        prompt,
        response_format_mode=mode,
    )
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    request = urllib.request.Request(
        groq_pilot.API_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        response = opener(request, timeout=groq_pilot.REQUEST_TIMEOUT_SECONDS)
    except urllib.error.HTTPError as error:
        try:
            raw_body = error.read(groq_pilot.MAX_RESPONSE_BYTES + 1)
            if len(raw_body) > groq_pilot.MAX_RESPONSE_BYTES:
                raw_body = b""
            return _sanitize_error(
                error.code,
                error.headers,
                raw_body,
                api_key,
                now,
            )
        finally:
            error.close()
    except (urllib.error.URLError, TimeoutError, OSError):
        return {
            "http_status": None,
            "error_category": "transport_failure",
            "correlation_id": None,
            "output_validation": "not_applicable",
        }

    try:
        status = response.getcode()
        headers = response.headers
        raw_body = response.read(groq_pilot.MAX_RESPONSE_BYTES + 1)
    except (OSError, TimeoutError):
        return {
            "http_status": None,
            "error_category": "transport_failure",
            "correlation_id": None,
            "output_validation": "not_applicable",
        }
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            close()

    status = _bounded_status(status)
    if status is None:
        return {
            "http_status": None,
            "error_category": "invalid_response",
            "correlation_id": None,
            "output_validation": "not_applicable",
        }
    if status < 200 or status >= 300:
        return _sanitize_error(status, headers, raw_body, api_key, now)
    return _success_outcome(status, headers, raw_body, api_key)


def _write_state(path: Path, state: dict[str, Any], *, create: bool = False) -> None:
    encoded = json.dumps(state, indent=2, sort_keys=True, ensure_ascii=True) + "\n"
    if create:
        with path.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        return

    temporary = path.with_name(path.name + ".tmp")
    if temporary.exists() or temporary.is_symlink():
        raise ValueError("A/B temporary state path is already in use.")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _new_state(source_commit: str) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "experiment_id": str(uuid.uuid4()),
        "source_commit": source_commit,
        "model_id": MODEL_ID,
        "task_id": TASK_ID,
        "request_cap": MAX_REQUESTS,
        "minimum_seconds_between_starts": groq_pilot.MIN_REQUEST_INTERVAL_SECONDS,
        "reservations": [],
    }


def _record_outcome(
    state_path: Path,
    state: dict[str, Any],
    reservation_index: int,
    outcome: dict[str, Any],
) -> None:
    if set(outcome) != {
        "http_status",
        "error_category",
        "correlation_id",
        "output_validation",
    }:
        raise ValueError("A/B result schema is not allowlisted.")
    category = outcome["error_category"]
    if category is not None and category not in TERMINAL_ERROR_CATEGORIES:
        outcome["error_category"] = "provider_error_other"
    if outcome["output_validation"] not in OUTPUT_VALIDATION_VALUES:
        outcome["output_validation"] = "not_applicable"
    correlation_id = groq_pilot._validated_correlation_id(
        outcome["correlation_id"]
    )
    if correlation_id is not None and outcome["correlation_id"] != correlation_id:
        correlation_id = None
    outcome["correlation_id"] = correlation_id
    reservation = state["reservations"][reservation_index]
    if reservation["outcome"] is not None:
        raise ValueError("A/B reservation already has an outcome.")
    reservation["outcome"] = outcome
    _write_state(state_path, state)


def _stop_after(outcome: dict[str, Any]) -> bool:
    status = outcome["http_status"]
    if status in STOP_HTTP_STATUSES or status is None:
        return True
    if status == 400 or 200 <= status < 300:
        return False
    return True


def run_ab(
    state_path: Path,
    source_commit: str,
    api_key: str,
    *,
    opener: Callable[..., Any] = groq_pilot.windows_curl_open,
    clock: Callable[[], float] = time.monotonic,
    wall_clock: Callable[[], float] = time.time,
    sleeper: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    if state_path.exists() or state_path.is_symlink():
        raise UnresolvedReservationError(
            "A/B output already exists; requests are never replayed or resumed automatically."
        )
    if not SOURCE_COMMIT_PATTERN.fullmatch(source_commit):
        raise ValueError("A/B source commit must be a full lowercase Git commit ID.")
    _pair_payloads()
    state = _new_state(source_commit)
    _write_state(state_path, state, create=True)

    last_started: float | None = None
    for variant, mode in VARIANTS:
        if len(state["reservations"]) >= MAX_REQUESTS:
            break
        if last_started is not None:
            delay = max(
                0.0,
                groq_pilot.MIN_REQUEST_INTERVAL_SECONDS - (clock() - last_started),
            )
            if delay:
                sleeper(delay)

        reservation = {
            "ordinal": len(state["reservations"]) + 1,
            "task_id": TASK_ID,
            "variant": variant,
            "outcome": None,
        }
        state["reservations"].append(reservation)
        reservation_index = len(state["reservations"]) - 1
        # Durable write-ahead reservation. Any interruption from this point
        # consumes the slot, even if no response is saved.
        _write_state(state_path, state)

        started = clock()
        outcome = _send_one(
            mode,
            api_key,
            opener=opener,
            now=wall_clock(),
        )
        last_started = started
        _record_outcome(state_path, state, reservation_index, outcome)
        if _stop_after(outcome):
            break
    return state


def _validate_output_path(path: Path, repo_root: Path) -> Path:
    if path.exists() or path.is_symlink():
        raise ValueError("A/B output must be a new, unused file.")
    path = path.resolve(strict=False)
    repo_root = repo_root.resolve(strict=True)
    if not path.parent.is_dir():
        raise ValueError("A/B output directory must already exist.")
    if repo_root == path or repo_root in path.parents:
        raise ValueError("A/B output must be outside the repository.")
    if path.name.lower() in {name.lower() for name in FORBIDDEN_OUTPUT_NAMES}:
        raise ValueError("A/B output cannot target existing pilot or diagnostic files.")
    return path


def _offline_preflight(source_commit: str) -> dict[str, Any]:
    if not SOURCE_COMMIT_PATTERN.fullmatch(source_commit):
        raise ValueError("A/B source commit must be a full lowercase Git commit ID.")
    strict, json_object = _pair_payloads()
    system_prompt = strict["messages"][0]["content"]
    if "Return a JSON object" not in system_prompt or "string field named code" not in system_prompt:
        raise ValueError("Existing system prompt does not request the expected JSON object.")
    return {
        "offline_preflight": "PASS",
        "source_commit": source_commit,
        "python_version": ".".join(map(str, sys.version_info[:3])),
        "task_id": TASK_ID,
        "model_id": MODEL_ID,
        "request_cap": MAX_REQUESTS,
        "variants": [variant for variant, _ in VARIANTS],
        "response_format_only_variable": (
            strict["response_format"] != json_object["response_format"]
        ),
        "existing_prompt_requests_json": True,
        "success_shape": "JSON object with exactly one string field named code",
        "minimum_seconds_between_starts": groq_pilot.MIN_REQUEST_INTERVAL_SECONDS,
        "automatic_retries": 0,
        "stop_statuses": sorted(STOP_HTTP_STATUSES),
        "also_stop_on": [
            "transport_failure",
            "http_5xx",
            "http_status_other_than_200_or_400",
        ],
        "reservation_before_each_call": True,
        "unresolved_reservations_replayed": False,
        "grader_invoked": False,
    }


def _verify_source_commit(repo_root: Path, declared_commit: str) -> None:
    if not SOURCE_COMMIT_PATTERN.fullmatch(declared_commit):
        raise ValueError("A/B source commit must be a full lowercase Git commit ID.")
    completed = subprocess.run(
        ["git", "-C", str(repo_root.resolve(strict=True)), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0 or completed.stdout.strip() != declared_commit:
        raise ValueError("A/B source commit does not match the checked-out HEAD.")


def _read_api_key_stdin() -> str:
    raw = sys.stdin.buffer.readline(groq_pilot.MAX_API_KEY_STDIN_BYTES + 1)
    if not raw or len(raw) > groq_pilot.MAX_API_KEY_STDIN_BYTES:
        raise ValueError("Protected key input was not accepted.")
    raw = raw.rstrip(b"\r\n")
    if not raw or any(byte < 33 or byte > 126 for byte in raw):
        raise ValueError("Protected key input was not accepted.")
    return raw.decode("ascii")


def main() -> int:
    os.environ.pop("GROQ_API_KEY", None)
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-root", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--preflight", action="store_true")
    parser.add_argument("--run", action="store_true")
    args = parser.parse_args()
    repo_root = Path(args.repo_root)
    output = Path(args.output)
    if args.preflight == args.run:
        print("Choose exactly one of --preflight or --run.", file=sys.stderr)
        return 2
    try:
        if args.preflight:
            output = _validate_output_path(output, repo_root)
            _verify_source_commit(repo_root, args.source_commit)
            if sys.version_info[:2] != (3, 12):
                raise ValueError("A/B validation requires native Python 3.12.")
            result = _offline_preflight(args.source_commit)
            result["output_path"] = str(output)
            curl_binary = shutil.which("curl.exe")
            if not curl_binary:
                raise ValueError("Native Windows curl.exe is unavailable.")
            curl_version = subprocess.run(
                [curl_binary, "--version"],
                capture_output=True,
                text=True,
                check=False,
            )
            first_line = (
                curl_version.stdout.splitlines()[0]
                if curl_version.stdout
                else ""
            )
            if (
                curl_version.returncode != 0
                or not first_line.startswith("curl ")
                or "(Windows)" not in first_line
            ):
                raise ValueError("Native Windows curl.exe preflight failed.")
            result["native_curl"] = first_line
            print(json.dumps(result, sort_keys=True))
            return 0

        output = _validate_output_path(output, repo_root)
        _verify_source_commit(repo_root, args.source_commit)
        api_key = _read_api_key_stdin()
        run_ab(output, args.source_commit, api_key)
        api_key = ""
        return 0
    except UnresolvedReservationError:
        print(
            "A/B output already exists; refusing to replay or resume any reserved request.",
            file=sys.stderr,
        )
        return 1
    except Exception:
        print(
            "A/B validation stopped safely; no exception details, responses, or credentials were logged.",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
