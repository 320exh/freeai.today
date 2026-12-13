"""Opt-in, resumable local Groq client for the FreeAI.today coding pilot."""

from __future__ import annotations

import argparse
import email.utils
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from email.message import Message
from pathlib import Path
from typing import Any, Callable

import runner
from scoring import rank_routes, score_route
from suite import ATTEMPTS_PER_ROUTE, PYTHON_VERSION, SUITE_ID, SUITE_VERSION, TASKS

API_URL = "https://api.groq.com/openai/v1/chat/completions"
MODEL_IDS = ("openai/gpt-oss-120b", "openai/gpt-oss-20b")
MAX_REQUESTS_TOTAL = 72
MAX_REQUESTS_PER_MODEL = 42
MAX_RETRIES_PER_TASK = 1
MAX_REQUESTS_PER_TASK = MAX_RETRIES_PER_TASK + 1
MAX_COMPLETION_TOKENS = 3072
RESERVED_INPUT_TOKENS = 1536
RESERVED_TOKENS_PER_REQUEST = RESERVED_INPUT_TOKENS + MAX_COMPLETION_TOKENS
MIN_REQUEST_INTERVAL_SECONDS = 65
REQUEST_TIMEOUT_SECONDS = 90
MAX_RESPONSE_BYTES = 1_000_000
MAX_API_KEY_STDIN_BYTES = 4096
INPUT_FORMATTING_OVERHEAD_TOKENS = 256
PROTOCOL_ID = "freeai-coding-py-groq-gpt-oss/1.0.0"
CURL_METADATA_MARKER = b"__FREEAI_GROQ_CURL_META__"
# Keep diagnostics bounded to known tokens; provider messages are never stored.
PROVIDER_ERROR_TYPE_ALLOWLIST = frozenset(
    {
        "invalid_request_error",
        "authentication_error",
        "permission_error",
        "not_found_error",
        "rate_limit_error",
        "server_error",
    }
)
PROVIDER_ERROR_CODE_ALLOWLIST = frozenset(
    {
        "context_length_exceeded",
        "insufficient_quota",
        "invalid_api_key",
        "invalid_type",
        "invalid_value",
        "json_schema_validation_error",
        "model_not_found",
        "rate_limit_exceeded",
        "unsupported_parameter",
        "unsupported_value",
    }
)
CORRELATION_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\Z")
RETRYABLE_STATUSES = {
    "rate_limited",
    "provider_failure",
    "transport_failure",
    "invalid_response",
    "provider_incomplete",
}


def _route(model_id: str) -> dict[str, str]:
    return {
        "route_id": f"{model_id}__groq",
        "provider_id": "groq",
        "provider_model_id": model_id,
    }


ROUTES = tuple(_route(model_id) for model_id in MODEL_IDS)


@dataclass(frozen=True)
class ProviderResult:
    status: str
    code: str | None = None
    http_status: int | None = None
    retry_after_seconds: float | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    provider_error_type: str | None = None
    provider_error_code: str | None = None
    correlation_id: str | None = None

    @property
    def retriable(self) -> bool:
        return self.status in RETRYABLE_STATUSES


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _usage_count(value: Any) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def _parse_retry_after(headers: Any, now: float) -> float | None:
    value = headers.get("Retry-After") if headers is not None else None
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return max(0.0, float(value.strip()))
    except ValueError:
        try:
            parsed = email.utils.parsedate_to_datetime(value)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return max(0.0, parsed.timestamp() - now)
        except (TypeError, ValueError, OverflowError):
            return None


def _allowlisted_provider_token(value: Any, allowlist: frozenset[str]) -> str | None:
    if not isinstance(value, str) or len(value) > 64:
        return None
    normalized = value.lower()
    return normalized if normalized in allowlist else None


def _validated_correlation_id(value: Any) -> str | None:
    if not isinstance(value, str) or not CORRELATION_ID_PATTERN.fullmatch(value):
        return None
    return value


def _response_correlation_id(headers: Any, payload: Any) -> str | None:
    if headers is not None:
        for name in ("x-request-id", "x-groq-request-id"):
            try:
                value = headers.get(name)
            except (AttributeError, TypeError):
                value = None
            correlation_id = _validated_correlation_id(value)
            if correlation_id is not None:
                return correlation_id

    if isinstance(payload, dict):
        groq_metadata = payload.get("x_groq")
        if isinstance(groq_metadata, dict):
            return _validated_correlation_id(groq_metadata.get("id"))
    return None


class _CurlResponse:
    def __init__(self, status: int, headers: Message, body: bytes) -> None:
        self._status = status
        self.headers = headers
        self._body = io.BytesIO(body)

    def getcode(self) -> int:
        return self._status

    def read(self, limit: int = -1) -> bytes:
        return self._body.read(limit)

    def close(self) -> None:
        self._body.close()


def _curl_config_quote(value: str) -> str:
    if any(ord(character) < 32 or ord(character) > 126 for character in value):
        raise urllib.error.URLError("Request header contains unsupported characters.")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def windows_curl_open(request: Any, timeout: float = REQUEST_TIMEOUT_SECONDS) -> Any:
    """Send a pilot request through native Windows curl.exe, keeping auth on stdin."""
    curl_binary = shutil.which("curl.exe")
    if not curl_binary:
        raise urllib.error.URLError("Native Windows curl.exe is unavailable.")

    parsed_url = urllib.parse.urlsplit(request.full_url)
    is_loopback_http = (
        parsed_url.scheme == "http"
        and parsed_url.hostname in {"127.0.0.1", "localhost", "::1"}
    )
    if parsed_url.scheme != "https" and not is_loopback_http:
        raise urllib.error.URLError("Pilot requests require HTTPS.")

    authorization = request.get_header("Authorization") or request.get_header(
        "authorization"
    )
    if (
        not isinstance(authorization, str)
        or not authorization.startswith("Bearer ")
        or any(ord(character) < 32 or ord(character) > 126 for character in authorization)
    ):
        raise urllib.error.URLError("A valid authorization header is required.")
    credential = authorization.removeprefix("Bearer ")
    content_type = request.get_header("Content-type") or request.get_header(
        "Content-Type"
    )
    if (
        not isinstance(content_type, str)
        or any(ord(character) < 32 or ord(character) > 126 for character in content_type)
    ):
        raise urllib.error.URLError("A valid content type is required.")

    request_body = request.data
    if not isinstance(request_body, bytes):
        raise urllib.error.URLError("Pilot request body must be bytes.")
    try:
        body_argument = request_body.decode("utf-8")
    except UnicodeDecodeError as error:
        raise urllib.error.URLError("Pilot request body must be UTF-8 JSON.") from error
    if credential.encode("ascii") in request_body:
        raise urllib.error.URLError("Authorization must not appear in the request body.")

    # --disable must be first: ignore user curlrc. No -L, no insecure TLS option,
    # and --retry 0 preserves the pilot's own single-retry accounting.
    command = [
        curl_binary,
        "--disable",
        "--silent",
        "--show-error",
        "--connect-timeout",
        str(min(15, max(1, int(timeout)))),
        "--max-time",
        str(max(1, int(timeout))),
        "--max-filesize",
        str(MAX_RESPONSE_BYTES),
        "--noproxy",
        "*",
        "--proto",
        "=http" if is_loopback_http else "=https",
        "--retry",
        "0",
        "--request",
        request.get_method(),
        "--header",
        f"Content-Type: {content_type}",
        "--data-binary",
        body_argument,
        "--write-out",
        (
            "%{stderr}__FREEAI_GROQ_CURL_META__%{http_code}\\n"
            "%header{retry-after}\\n"
            "%header{x-request-id}\\n"
            "%header{x-groq-request-id}\\n"
        ),
        "--config",
        "-",
        request.full_url,
    ]
    if any(credential in argument for argument in command):
        raise urllib.error.URLError("Authorization was rejected from curl arguments.")

    config = f"header = {_curl_config_quote('Authorization: ' + authorization)}\n"
    try:
        completed = subprocess.run(
            command,
            input=config.encode("ascii"),
            capture_output=True,
            timeout=max(1, int(timeout) + 5),
            check=False,
            env=runner.sandbox_subprocess_environment(),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise urllib.error.URLError("Native Windows curl.exe failed.") from error
    finally:
        config = ""

    marker_index = completed.stderr.rfind(CURL_METADATA_MARKER)
    if marker_index < 0:
        raise urllib.error.URLError("Native Windows curl.exe returned no HTTP status.")
    metadata = completed.stderr[marker_index + len(CURL_METADATA_MARKER) :].splitlines()
    if not metadata or not re.fullmatch(rb"[0-9]{3}", metadata[0]):
        raise urllib.error.URLError("Native Windows curl.exe returned invalid status metadata.")
    if completed.returncode != 0:
        raise urllib.error.URLError("Native Windows curl.exe request failed.")
    if len(completed.stdout) > MAX_RESPONSE_BYTES:
        raise urllib.error.URLError("Provider response exceeded the pilot response limit.")

    status = int(metadata[0])
    if status == 0:
        raise urllib.error.URLError("Native Windows curl.exe returned no HTTP response.")
    headers = Message()
    if len(metadata) > 1:
        retry_after = metadata[1].decode("ascii", errors="ignore").strip()
        if retry_after and "\r" not in retry_after and "\n" not in retry_after:
            headers["Retry-After"] = retry_after
    for index, name in ((2, "X-Request-Id"), (3, "X-Groq-Request-Id")):
        if len(metadata) <= index:
            continue
        try:
            value = metadata[index].decode("ascii")
        except UnicodeDecodeError:
            continue
        if value:
            headers[name] = value
    if status < 200 or status >= 300:
        raise urllib.error.HTTPError(
            request.full_url,
            status,
            "Groq request failed",
            headers,
            io.BytesIO(completed.stdout),
        )
    return _CurlResponse(status, headers, completed.stdout)


def _error_status(
    status: int,
    headers: Any,
    raw_body: bytes,
    now: float,
    *,
    api_key: str | None = None,
) -> ProviderResult:
    """Convert provider errors to bounded, non-sensitive status metadata."""
    error_code = ""
    error_type = ""
    error_message = ""
    payload: Any = None
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        error = payload.get("error", {}) if isinstance(payload, dict) else {}
        if isinstance(error, dict):
            error_code = str(error.get("code", "")).lower()
            error_type = str(error.get("type", "")).lower()
            error_message = str(error.get("message", "")).lower()
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError):
        pass

    correlation_id = _response_correlation_id(headers, payload)
    if api_key and correlation_id and api_key in correlation_id:
        correlation_id = None
    diagnostic_fields = {
        "provider_error_type": _allowlisted_provider_token(
            error_type, PROVIDER_ERROR_TYPE_ALLOWLIST
        ),
        "provider_error_code": _allowlisted_provider_token(
            error_code, PROVIDER_ERROR_CODE_ALLOWLIST
        ),
        "correlation_id": correlation_id,
    }
    if status == 429:
        quota_markers = (
            "quota",
            "daily",
            "per day",
            "per-day",
            "insufficient_quota",
            "tokens per day",
            "requests per day",
            "tokens/day",
            "requests/day",
        )
        is_quota = any(
            marker in f"{error_code} {error_type} {error_message}"
            for marker in quota_markers
        )
        return ProviderResult(
            "quota_exhausted" if is_quota else "rate_limited",
            http_status=status,
            retry_after_seconds=_parse_retry_after(headers, now),
            **diagnostic_fields,
        )
    if status == 401:
        result_status = "authentication_failure"
    elif status == 403:
        result_status = "access_failure"
    elif status == 404:
        result_status = "route_failure"
    elif status >= 500:
        result_status = "provider_failure"
    else:
        result_status = "request_rejected"
    return ProviderResult(
        result_status,
        http_status=status,
        **diagnostic_fields,
    )


def _read_response(response: Any) -> tuple[int, Any, bytes]:
    try:
        status = response.getcode()
        headers = response.headers
        body = response.read(MAX_RESPONSE_BYTES + 1)
        if len(body) > MAX_RESPONSE_BYTES:
            return status, headers, b""
        return status, headers, body
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            close()


def _completion_payload(
    model_id: str,
    task_prompt: str,
    *,
    response_format_mode: str = "json_schema",
) -> dict[str, Any]:
    if model_id not in MODEL_IDS:
        raise ValueError("The pilot only supports its two allowlisted Groq models.")
    if response_format_mode == "json_schema":
        response_format = {
            "type": "json_schema",
            "json_schema": {
                "name": "python_solution",
                "strict": True,
                "schema": {
                    "type": "object",
                    "properties": {"code": {"type": "string"}},
                    "required": ["code"],
                    "additionalProperties": False,
                },
            },
        }
    elif response_format_mode == "json_object":
        response_format = {"type": "json_object"}
    else:
        raise ValueError("Unsupported Groq response-format validation mode.")

    system_prompt = (
        "Implement the requested Python task. Return a JSON object with one "
        "string field named code containing a complete Python solution that "
        "defines solve(data). Do not include Markdown fences."
    )
    if (
        len(system_prompt.encode("utf-8"))
        + len(task_prompt.encode("utf-8"))
        + INPUT_FORMATTING_OVERHEAD_TOKENS
        > RESERVED_INPUT_TOKENS
    ):
        raise ValueError("Task prompt exceeds the pilot's reserved input-token budget.")

    payload = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": task_prompt},
        ],
        "n": 1,
        "max_completion_tokens": MAX_COMPLETION_TOKENS,
        "reasoning_effort": "high",
        "include_reasoning": False,
        "temperature": 1,
        "top_p": 1,
        "response_format": response_format,
    }
    return payload


def _completion_request(
    model_id: str,
    task_prompt: str,
    api_key: str,
    *,
    opener: Callable[..., Any] = windows_curl_open,
    now: float | None = None,
) -> ProviderResult:
    payload = _completion_payload(model_id, task_prompt)
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    request = urllib.request.Request(
        API_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    now_value = time.time() if now is None else now
    try:
        response = opener(request, timeout=REQUEST_TIMEOUT_SECONDS)
    except urllib.error.HTTPError as error:
        try:
            raw_body = error.read(MAX_RESPONSE_BYTES + 1)
            if len(raw_body) > MAX_RESPONSE_BYTES:
                raw_body = b""
        finally:
            error.close()
        return _error_status(
            error.code,
            error.headers,
            raw_body,
            now_value,
            api_key=api_key,
        )
    except (urllib.error.URLError, TimeoutError, OSError):
        return ProviderResult("transport_failure")

    try:
        status, headers, raw_body = _read_response(response)
    except (OSError, TimeoutError):
        return ProviderResult("transport_failure")
    if status < 200 or status >= 300:
        return _error_status(
            status,
            headers,
            raw_body,
            now_value,
            api_key=api_key,
        )
    if not raw_body:
        return ProviderResult("provider_failure", http_status=status)
    try:
        result = json.loads(raw_body.decode("utf-8"))
        usage = result.get("usage", {}) if isinstance(result, dict) else {}
        prompt_tokens = _usage_count(
            usage.get("prompt_tokens") if isinstance(usage, dict) else None
        )
        completion_tokens = _usage_count(
            usage.get("completion_tokens") if isinstance(usage, dict) else None
        )
        choices = result.get("choices") if isinstance(result, dict) else None
        choice = choices[0] if isinstance(choices, list) and choices else None
        message = choice.get("message") if isinstance(choice, dict) else None
        finish_reason = choice.get("finish_reason") if isinstance(choice, dict) else None
        if finish_reason == "length":
            return ProviderResult(
                "truncated_response",
                http_status=status,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
            )
        if not isinstance(message, dict):
            return ProviderResult("invalid_response", http_status=status)
        if message.get("refusal"):
            return ProviderResult("provider_refusal", http_status=status)
        content = message.get("content")
        if finish_reason != "stop":
            return ProviderResult(
                "provider_incomplete",
                http_status=status,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
            )
        decoded_content = json.loads(content) if isinstance(content, str) else None
        code = decoded_content.get("code") if isinstance(decoded_content, dict) else None
        if not isinstance(code, str):
            return ProviderResult(
                "invalid_response",
                http_status=status,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
            )
        return ProviderResult(
            "success",
            code=code,
            http_status=status,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, IndexError):
        return ProviderResult("invalid_response", http_status=status)


def _protocol(image: str, image_id: str, max_requests_total: int) -> dict[str, Any]:
    return {
        "protocol_id": PROTOCOL_ID,
        "suite": {
            "suite_id": SUITE_ID,
            "suite_version": SUITE_VERSION,
            "python_version": PYTHON_VERSION,
            "tasks": len(TASKS),
            "attempts_per_model": ATTEMPTS_PER_ROUTE,
        },
        "routes": list(ROUTES),
        "model_settings": {
            "n": 1,
            "max_completion_tokens": MAX_COMPLETION_TOKENS,
            "reasoning_effort": "high",
            "include_reasoning": False,
            "temperature": 1,
            "top_p": 1,
            "response_format": "strict_json_schema",
        },
        "limits": {
            "max_requests_total": max_requests_total,
            "max_requests_per_model": MAX_REQUESTS_PER_MODEL,
            "max_requests_per_task": MAX_REQUESTS_PER_TASK,
            "reserved_input_tokens_per_request": RESERVED_INPUT_TOKENS,
            "input_formatting_overhead_tokens": INPUT_FORMATTING_OVERHEAD_TOKENS,
            "reserved_completion_tokens_per_request": MAX_COMPLETION_TOKENS,
            "reserved_tokens_per_request": RESERVED_TOKENS_PER_REQUEST,
            "max_reserved_tokens_per_model": (
                MAX_REQUESTS_PER_MODEL * RESERVED_TOKENS_PER_REQUEST
            ),
            "minimum_seconds_between_request_starts": MIN_REQUEST_INTERVAL_SECONDS,
        },
        "sandbox": {
            "image": image,
            "image_id": image_id,
            "network": "none",
        },
        "groq_docs_checked": "2026-12-12",
    }


def _new_state(protocol: dict[str, Any]) -> dict[str, Any]:
    models: dict[str, Any] = {}
    for route in ROUTES:
        model_id = route["provider_model_id"]
        models[model_id] = {
            "route": route,
            "attempts": [
                {
                    "attempt": number,
                    "access_status": "not_run",
                    "grading_status": "not_run",
                    "task_results": {},
                    "tasks": {
                        task.id: {
                            "status": "pending",
                            "requests": [],
                            "code": None,
                            "evaluation": None,
                        }
                        for task in TASKS
                    },
                }
                for number in range(1, ATTEMPTS_PER_ROUTE + 1)
            ],
        }
    return {
        "schema_version": "freeai-groq-pilot-state/1",
        "run_id": str(uuid.uuid4()),
        "created_at": _now_iso(),
        "protocol": protocol,
        "request_budget": {
            "total_reserved": 0,
            "reserved_by_model": {model_id: 0 for model_id in MODEL_IDS},
            "next_request_not_before": None,
        },
        "models": models,
    }


def _validate_state(state: dict[str, Any], protocol: dict[str, Any]) -> None:
    """Fail closed if a resume journal is malformed or its cap was edited."""
    models = state.get("models")
    if (
        state.get("schema_version") != "freeai-groq-pilot-state/1"
        or state.get("protocol") != protocol
        or not isinstance(models, dict)
        or set(models) != set(MODEL_IDS)
    ):
        raise ValueError("Existing pilot state does not match this protocol.")
    budget = state.get("request_budget")
    if not isinstance(budget, dict):
        raise ValueError("Existing pilot request accounting is invalid.")
    reserved_by_model = budget.get("reserved_by_model")
    if (
        not isinstance(reserved_by_model, dict)
        or set(reserved_by_model) != set(MODEL_IDS)
    ):
        raise ValueError("Existing pilot per-model request accounting is invalid.")

    valid_request_statuses = {
        "in_progress",
        "interrupted_unknown",
        "success",
        "quota_exhausted",
        "rate_limited",
        "authentication_failure",
        "access_failure",
        "route_failure",
        "provider_failure",
        "transport_failure",
        "truncated_response",
        "provider_refusal",
        "invalid_response",
        "provider_incomplete",
        "request_rejected",
        "token_budget_violation",
    }
    observed_total = 0
    for model_id in MODEL_IDS:
        model_state = models[model_id]
        if not isinstance(model_state, dict):
            raise ValueError("Existing pilot model state is invalid.")
        if model_state.get("route") != _route(model_id):
            raise ValueError("Existing pilot route attribution is invalid.")
        attempts = model_state.get("attempts")
        if (
            not isinstance(attempts, list)
            or len(attempts) != ATTEMPTS_PER_ROUTE
            or any(not isinstance(attempt, dict) for attempt in attempts)
            or [attempt.get("attempt") for attempt in attempts]
            != list(range(1, ATTEMPTS_PER_ROUTE + 1))
        ):
            raise ValueError("Existing pilot attempt coverage is invalid.")
        observed_model_requests = 0
        for attempt in attempts:
            tasks = attempt.get("tasks")
            if not isinstance(tasks, dict) or set(tasks) != {
                task.id for task in TASKS
            }:
                raise ValueError("Existing pilot task coverage is invalid.")
            for task_state in tasks.values():
                if not isinstance(task_state, dict):
                    raise ValueError("Existing pilot task state is invalid.")
                requests = task_state.get("requests")
                if not isinstance(requests, list) or len(requests) > MAX_REQUESTS_PER_TASK:
                    raise ValueError("Existing pilot task request history is invalid.")
                observed_model_requests += len(requests)
                for request in requests:
                    if (
                        not isinstance(request, dict)
                        or request.get("status") not in valid_request_statuses
                        or request.get("reserved_tokens")
                        != RESERVED_TOKENS_PER_REQUEST
                    ):
                        raise ValueError("Existing pilot request reservation is invalid.")
                    for field, allowlist in (
                        ("provider_error_type", PROVIDER_ERROR_TYPE_ALLOWLIST),
                        ("provider_error_code", PROVIDER_ERROR_CODE_ALLOWLIST),
                    ):
                        if field in request and _allowlisted_provider_token(
                            request[field], allowlist
                        ) != request[field]:
                            raise ValueError(
                                "Existing pilot provider diagnostics are invalid."
                            )
                    if (
                        "correlation_id" in request
                        and _validated_correlation_id(request["correlation_id"])
                        != request["correlation_id"]
                    ):
                        raise ValueError(
                            "Existing pilot provider diagnostics are invalid."
                        )
                code = task_state.get("code")
                if code is not None:
                    if not isinstance(code, str) or not any(
                        request.get("status") == "success" for request in requests
                    ):
                        raise ValueError("Existing pilot saved response is invalid.")
                    expected_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
                    if task_state.get("code_sha256") != expected_hash:
                        raise ValueError("Existing pilot candidate integrity check failed.")
        if (
            not isinstance(reserved_by_model[model_id], int)
            or isinstance(reserved_by_model[model_id], bool)
            or reserved_by_model[model_id] != observed_model_requests
            or observed_model_requests > MAX_REQUESTS_PER_MODEL
        ):
            raise ValueError("Existing pilot per-model request cap is invalid.")
        observed_total += observed_model_requests

    if (
        not isinstance(budget.get("total_reserved"), int)
        or isinstance(budget.get("total_reserved"), bool)
        or budget["total_reserved"] != observed_total
        or observed_total > protocol["limits"]["max_requests_total"]
    ):
        raise ValueError("Existing pilot total request cap is invalid.")


def _atomic_json_write(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)
            json.dump(value, temporary, indent=2, sort_keys=True, ensure_ascii=False)
            temporary.write("\n")
            temporary.flush()
            os.fsync(temporary.fileno())
        os.replace(temporary_path, path)
    finally:
        if temporary_path is not None and temporary_path.exists():
            temporary_path.unlink()


def _route_artifact(model_id: str, model_state: dict[str, Any]) -> dict[str, Any]:
    attempts: list[dict[str, Any]] = []
    for attempt in model_state["attempts"]:
        task_summaries: dict[str, Any] = {}
        for task_id, task_state in attempt["tasks"].items():
            request_history = [
                {
                    key: request.get(key)
                    for key in (
                        "status",
                        "http_status",
                        "retry_after_seconds",
                        "prompt_tokens",
                        "completion_tokens",
                        "reserved_tokens",
                        "provider_error_type",
                        "provider_error_code",
                        "correlation_id",
                    )
                    if key in request
                }
                for request in task_state["requests"]
            ]
            task_summaries[task_id] = {
                "status": task_state["status"],
                "requests": request_history,
                "evaluation": task_state["evaluation"],
            }
        attempts.append(
            {
                "attempt": attempt["attempt"],
                "access_status": attempt["access_status"],
                "grading_status": attempt["grading_status"],
                "tasks": task_summaries,
                "task_results": attempt["task_results"],
            }
        )

    score_input = [
        {
            "route": model_state["route"],
            "attempt": attempt["attempt"],
            "access_status": attempt["access_status"],
            "task_results": attempt["task_results"],
        }
        for attempt in model_state["attempts"]
    ]
    route_score = score_route(model_state["route"], score_input)
    return {
        "model_id": model_id,
        "route": model_state["route"],
        "attempts": attempts,
        "score": route_score,
    }


def _artifact(state: dict[str, Any]) -> dict[str, Any]:
    route_results = [
        _route_artifact(model_id, state["models"][model_id])
        for model_id in MODEL_IDS
    ]
    all_complete = all(result["score"]["status"] == "complete" for result in route_results)
    ranked = (
        rank_routes([result["score"] for result in route_results])
        if all_complete
        else []
    )
    protocol = state["protocol"]
    protocol_fingerprint = hashlib.sha256(
        json.dumps(protocol, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    requests_by_model = state["request_budget"]["reserved_by_model"]
    usage_totals: dict[str, dict[str, int]] = {}
    for model_id in MODEL_IDS:
        prompt_tokens = 0
        completion_tokens = 0
        for attempt in state["models"][model_id]["attempts"]:
            for task_state in attempt["tasks"].values():
                for request in task_state["requests"]:
                    prompt_tokens += request.get("prompt_tokens") or 0
                    completion_tokens += request.get("completion_tokens") or 0
        usage_totals[model_id] = {
            "prompt_tokens_reported": prompt_tokens,
            "completion_tokens_reported": completion_tokens,
            "requests_reserved": requests_by_model[model_id],
            "worst_case_tokens_reserved": (
                requests_by_model[model_id] * RESERVED_TOKENS_PER_REQUEST
            ),
        }
    return {
        "schema_version": "freeai-groq-coding-pilot-results/1",
        "run_id": state["run_id"],
        "created_at": state["created_at"],
        "updated_at": _now_iso(),
        "protocol": protocol,
        "protocol_fingerprint_sha256": protocol_fingerprint,
        "request_accounting": {
            "total_requests_reserved": state["request_budget"]["total_reserved"],
            "max_requests_total": protocol["limits"]["max_requests_total"],
            "max_requests_per_model": MAX_REQUESTS_PER_MODEL,
            "requests_and_usage_by_model": usage_totals,
        },
        "models": route_results,
        "ranking_status": (
            "complete_comparison_same_suite_and_protocol"
            if all_complete
            else "not_ranked_incomplete_or_noncomparable_runs"
        ),
        "ranking": ranked,
        "artifact_note": (
            "Sanitized review artifact: generated source code, prompts, credentials, "
            "and raw provider error bodies are not included. The adjacent state file "
            "and work directory contain generated candidate code for local resume."
        ),
    }


def _checkpoint(state_path: Path, output_path: Path, state: dict[str, Any]) -> None:
    _atomic_json_write(state_path, state)
    _atomic_json_write(output_path, _artifact(state))


def _state_path(output_path: Path) -> Path:
    return output_path.with_name(f"{output_path.stem}.state.json")


@contextmanager
def _pilot_lock(lock_path: Path):
    """Serialize runs sharing a state file so durable request caps cannot race."""
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    lock_file = lock_path.open("a+b")
    locked = False
    windows_lock_module = None
    try:
        if os.name == "nt":
            import msvcrt

            windows_lock_module = msvcrt
            if lock_path.stat().st_size == 0:
                lock_file.write(b"\0")
                lock_file.flush()
            lock_file.seek(0)
            msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        locked = True
    except OSError as error:
        lock_file.close()
        raise ValueError(
            "Another pilot process already holds the output's run lock."
        ) from error
    try:
        yield
    finally:
        if locked:
            try:
                if windows_lock_module is not None:
                    lock_file.seek(0)
                    windows_lock_module.locking(
                        lock_file.fileno(),
                        windows_lock_module.LK_UNLCK,
                        1,
                    )
                else:
                    import fcntl

                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
            finally:
                lock_file.close()


def _attempt_directory(work_directory: Path, model_id: str, attempt: int) -> Path:
    safe_model = model_id.replace("/", "__")
    return work_directory / safe_model / f"attempt-{attempt}"


def _write_solution(
    attempt_directory: Path,
    task_id: str,
    code: str,
) -> Path:
    attempt_directory.mkdir(parents=True, exist_ok=True)
    runner.validate_attempt_directory(attempt_directory)
    solution_path = attempt_directory / f"{task_id}.py"
    if solution_path.is_symlink():
        raise ValueError(f"Solution file must not be a symlink: {task_id}")
    solution_path.write_text(code, encoding="utf-8", newline="\n")
    return solution_path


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
    budget = state["request_budget"]
    if (
        budget["total_reserved"] >= max_requests_total
        or budget["reserved_by_model"][model_id] >= MAX_REQUESTS_PER_MODEL
    ):
        return None

    next_allowed = budget.get("next_request_not_before")
    if isinstance(next_allowed, (int, float)):
        delay = max(0.0, float(next_allowed) - clock())
        if delay:
            sleeper(delay)
    started_at = clock()
    budget["total_reserved"] += 1
    budget["reserved_by_model"][model_id] += 1
    budget["next_request_not_before"] = started_at + MIN_REQUEST_INTERVAL_SECONDS
    request_record = {
        "status": "in_progress",
        "reserved_tokens": RESERVED_TOKENS_PER_REQUEST,
        "started_at": datetime.fromtimestamp(started_at, timezone.utc).isoformat(),
    }
    task_state["requests"].append(request_record)
    checkpoint()
    return request_record


def _apply_provider_result(
    request_record: dict[str, Any],
    task_state: dict[str, Any],
    result: ProviderResult,
) -> None:
    request_record["status"] = result.status
    request_record["http_status"] = result.http_status
    request_record["retry_after_seconds"] = result.retry_after_seconds
    request_record["prompt_tokens"] = result.prompt_tokens
    request_record["completion_tokens"] = result.completion_tokens
    for field in (
        "provider_error_type",
        "provider_error_code",
        "correlation_id",
    ):
        value = getattr(result, field)
        if value is not None:
            request_record[field] = value
    if result.status == "success":
        assert result.code is not None
        task_state["code"] = result.code
        task_state["code_sha256"] = hashlib.sha256(
            result.code.encode("utf-8")
        ).hexdigest()
        task_state["status"] = "generated"
    else:
        task_state["status"] = result.status


def _run_task_request(
    *,
    state: dict[str, Any],
    state_path: Path,
    output_path: Path,
    model_id: str,
    task_prompt: str,
    task_state: dict[str, Any],
    max_requests_total: int,
    api_key: str,
    opener: Callable[..., Any],
    clock: Callable[[], float],
    sleeper: Callable[[float], None],
) -> str:
    def save() -> None:
        _checkpoint(state_path, output_path, state)

    while len(task_state["requests"]) < MAX_REQUESTS_PER_TASK:
        request_record = _reserve_request(
            state,
            model_id,
            task_state,
            max_requests_total=max_requests_total,
            clock=clock,
            sleeper=sleeper,
            checkpoint=save,
        )
        if request_record is None:
            task_state["status"] = "request_cap_reached"
            save()
            return task_state["status"]
        result = _completion_request(
            model_id,
            task_prompt,
            api_key,
            opener=opener,
            now=clock(),
        )
        if result.status == "success" and (
            (result.prompt_tokens is not None and result.prompt_tokens > RESERVED_INPUT_TOKENS)
            or (
                result.completion_tokens is not None
                and result.completion_tokens > MAX_COMPLETION_TOKENS
            )
        ):
            result = ProviderResult(
                "token_budget_violation",
                http_status=result.http_status,
                prompt_tokens=result.prompt_tokens,
                completion_tokens=result.completion_tokens,
            )
        _apply_provider_result(request_record, task_state, result)
        if result.retry_after_seconds is not None:
            budget = state["request_budget"]
            retry_not_before = clock() + result.retry_after_seconds
            budget["next_request_not_before"] = max(
                budget.get("next_request_not_before") or retry_not_before,
                retry_not_before,
            )
        save()
        if result.status == "success":
            return "generated"
        if (
            not result.retriable
            or len(task_state["requests"]) >= MAX_REQUESTS_PER_TASK
        ):
            return result.status
    return task_state["status"]


def _attempt_access_status(attempt_state: dict[str, Any]) -> str:
    statuses = [task["status"] for task in attempt_state["tasks"].values()]
    if all(status in {"generated", "evaluated"} for status in statuses):
        return "success"
    for status in (
        "quota_exhausted",
        "authentication_failure",
        "access_failure",
        "route_failure",
        "rate_limited",
        "provider_failure",
        "transport_failure",
        "truncated_response",
        "provider_refusal",
        "invalid_response",
        "provider_incomplete",
        "request_rejected",
        "token_budget_violation",
        "interrupted_unknown",
        "request_cap_reached",
    ):
        if status in statuses:
            return status
    return "incomplete"


def _grade_attempt(
    state: dict[str, Any],
    state_path: Path,
    output_path: Path,
    work_directory: Path,
    model_id: str,
    attempt_state: dict[str, Any],
    *,
    image: str,
    docker_binary: str,
) -> None:
    attempt_number = attempt_state["attempt"]
    attempt_directory = _attempt_directory(work_directory, model_id, attempt_number)
    for task in TASKS:
        task_state = attempt_state["tasks"][task.id]
        code = task_state.get("code")
        if not isinstance(code, str):
            attempt_state["grading_status"] = "not_ready"
            _checkpoint(state_path, output_path, state)
            return
        expected_hash = task_state.get("code_sha256")
        actual_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
        if expected_hash != actual_hash:
            raise ValueError("Saved candidate integrity check failed.")
        _write_solution(attempt_directory, task.id, code)

    attempt_state["access_status"] = "success"
    try:
        result = runner.evaluate_attempt(
            attempt_directory,
            state["models"][model_id]["route"],
            attempt_number,
            image=image,
            docker_binary=docker_binary,
        )
    except runner.SandboxUnavailable:
        attempt_state["grading_status"] = "sandbox_unavailable"
        attempt_state["task_results"] = {}
        _checkpoint(state_path, output_path, state)
        return
    except (OSError, ValueError):
        attempt_state["grading_status"] = "grading_error"
        attempt_state["task_results"] = {}
        _checkpoint(state_path, output_path, state)
        return

    attempt_state["task_results"] = result.get("task_results", {})
    attempt_state["grading_status"] = (
        "complete"
        if len(attempt_state["task_results"]) == len(TASKS)
        and all(
            isinstance(task_result, dict)
            and task_result.get("sandbox_status") == "complete"
            for task_result in attempt_state["task_results"].values()
        )
        else "incomplete"
    )
    for task in TASKS:
        task_state = attempt_state["tasks"][task.id]
        task_state["status"] = "evaluated"
        task_state["evaluation"] = attempt_state["task_results"].get(task.id)
    _checkpoint(state_path, output_path, state)


def _load_or_create_state(
    output_path: Path,
    protocol: dict[str, Any],
) -> tuple[dict[str, Any], Path]:
    state_path = _state_path(output_path)
    if state_path.exists():
        state = json.loads(state_path.read_text(encoding="utf-8"))
        if not isinstance(state, dict) or state.get("schema_version") != "freeai-groq-pilot-state/1":
            raise ValueError("Existing pilot state file has an unsupported format.")
        if state.get("protocol") != protocol:
            raise ValueError(
                "Existing pilot state uses a different protocol or cap; resume with "
                "the original image and --max-requests value."
            )
        _validate_state(state, protocol)
        return state, state_path
    if output_path.exists():
        raise ValueError(
            "Result file already exists without resumable state; choose a new output path."
        )
    if output_path.with_name(f"{output_path.stem}-work").exists():
        raise ValueError("Pilot work directory already exists without resumable state.")
    state = _new_state(protocol)
    _validate_state(state, protocol)
    return state, state_path


def _run_pilot_locked(
    output_path: Path,
    *,
    image: str,
    docker_binary: str = "docker",
    max_requests_total: int = MAX_REQUESTS_TOTAL,
    retry_failed: bool = False,
    retry_interrupted: bool = False,
    opener: Callable[..., Any] = windows_curl_open,
    api_key_provider: Callable[[], str] | None = None,
    clock: Callable[[], float] = time.time,
    sleeper: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Run/resume a capped local pilot. Only this function can make API calls."""
    if not 1 <= max_requests_total <= MAX_REQUESTS_TOTAL:
        raise ValueError(f"--max-requests must be between 1 and {MAX_REQUESTS_TOTAL}.")
    output_path = output_path.resolve()
    output_parent = output_path.parent
    runner.validate_attempt_directory(output_parent)
    if not output_parent.is_dir():
        raise ValueError("Result directory must already exist.")

    # Fail closed before reading the key or reserving/sending any model request.
    image_id = runner.ensure_image_available(image, docker_binary)
    api_key = (
        api_key_provider()
        if api_key_provider is not None
        else os.environ.get("GROQ_API_KEY")
    )
    if not api_key:
        raise ValueError("API key was not provided after the sandbox preflight.")
    protocol = _protocol(image, image_id, max_requests_total)
    state, state_path = _load_or_create_state(output_path, protocol)
    work_directory = output_path.with_name(f"{output_path.stem}-work")
    if not work_directory.exists():
        work_directory.mkdir(parents=True)
    runner.validate_attempt_directory(work_directory)

    def save() -> None:
        _checkpoint(state_path, output_path, state)

    save()
    stop_all = False
    for model_id in MODEL_IDS:
        model_state = state["models"][model_id]
        for attempt_state in model_state["attempts"]:
            for task in TASKS:
                task_state = attempt_state["tasks"][task.id]
                if isinstance(task_state.get("code"), str):
                    task_state["status"] = (
                        "evaluated"
                        if task_state.get("evaluation") is not None
                        else "generated"
                    )
                    _write_solution(
                        _attempt_directory(
                            work_directory, model_id, attempt_state["attempt"]
                        ),
                        task.id,
                        task_state["code"],
                    )
                    continue
                requests = task_state["requests"]
                if requests and requests[-1].get("status") == "in_progress":
                    requests[-1]["status"] = "interrupted_unknown"
                    task_state["status"] = "interrupted_unknown"
                    save()
                    if not retry_interrupted:
                        continue
                elif task_state["status"] not in {"pending", "interrupted_unknown"}:
                    if task_state["status"] == "token_budget_violation":
                        stop_all = True
                        break
                    if not retry_failed:
                        if task_state["status"] in {
                            "quota_exhausted",
                            "authentication_failure",
                            "access_failure",
                        }:
                            stop_all = True
                        if stop_all:
                            break
                        continue
                    if task_state["status"] == "interrupted_unknown" and not retry_interrupted:
                        continue

                if task_state["status"] == "interrupted_unknown" and not retry_interrupted:
                    continue
                _run_task_request(
                    state=state,
                    state_path=state_path,
                    output_path=output_path,
                    model_id=model_id,
                    task_prompt=task.prompt,
                    task_state=task_state,
                    max_requests_total=max_requests_total,
                    api_key=api_key,
                    opener=opener,
                    clock=clock,
                    sleeper=sleeper,
                )
                if task_state["status"] in {
                    "quota_exhausted",
                    "authentication_failure",
                    "access_failure",
                    "token_budget_violation",
                }:
                    stop_all = True
                    break
            attempt_state["access_status"] = _attempt_access_status(attempt_state)
            if all(
                isinstance(task_state.get("code"), str)
                for task_state in attempt_state["tasks"].values()
            ):
                _grade_attempt(
                    state,
                    state_path,
                    output_path,
                    work_directory,
                    model_id,
                    attempt_state,
                    image=image,
                    docker_binary=docker_binary,
                )
            else:
                save()
            if stop_all:
                break
        if stop_all:
            break

    # Keep unstarted work explicit in the durable artifact when the hard cap stops it.
    for model_state in state["models"].values():
        for attempt_state in model_state["attempts"]:
            for task_state in attempt_state["tasks"].values():
                if task_state["status"] == "pending":
                    budget = state["request_budget"]
                    if (
                        budget["total_reserved"] >= max_requests_total
                        or budget["reserved_by_model"][
                            model_state["route"]["provider_model_id"]
                        ]
                        >= MAX_REQUESTS_PER_MODEL
                    ):
                        task_state["status"] = "request_cap_reached"
            attempt_state["access_status"] = _attempt_access_status(attempt_state)
    save()
    return _artifact(state)


def run_pilot(
    output_path: Path,
    *,
    image: str,
    docker_binary: str = "docker",
    max_requests_total: int = MAX_REQUESTS_TOTAL,
    retry_failed: bool = False,
    retry_interrupted: bool = False,
    opener: Callable[..., Any] = windows_curl_open,
    api_key_provider: Callable[[], str] | None = None,
    clock: Callable[[], float] = time.time,
    sleeper: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Run/resume while holding an exclusive lock for this result path."""
    resolved_output = output_path.resolve()
    runner.validate_attempt_directory(resolved_output.parent)
    if not resolved_output.parent.is_dir():
        raise ValueError("Result directory must already exist.")
    lock_path = resolved_output.with_name(f"{resolved_output.stem}.lock")
    with _pilot_lock(lock_path):
        return _run_pilot_locked(
            resolved_output,
            image=image,
            docker_binary=docker_binary,
            max_requests_total=max_requests_total,
            retry_failed=retry_failed,
            retry_interrupted=retry_interrupted,
            opener=opener,
            api_key_provider=api_key_provider,
            clock=clock,
            sleeper=sleeper,
        )


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Opt-in local Groq pilot. Accepts a key on stdin after sandbox "
            "preflight or from the legacy process environment; never persists it."
        )
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--image",
        required=True,
        help="pre-cached Python 3.12 sandbox image pinned by sha256 digest",
    )
    parser.add_argument("--docker", default="docker")
    parser.add_argument(
        "--max-requests",
        type=int,
        default=MAX_REQUESTS_TOTAL,
        help=f"hard cap including retries (1-{MAX_REQUESTS_TOTAL}; default {MAX_REQUESTS_TOTAL})",
    )
    parser.add_argument(
        "--retry-failed",
        action="store_true",
        help="spend remaining capped requests retrying earlier provider failures",
    )
    parser.add_argument(
        "--retry-interrupted",
        action="store_true",
        help="explicitly retry an ambiguously interrupted request (consumes another slot)",
    )
    parser.add_argument(
        "--api-key-stdin",
        action="store_true",
        help="read the API key from stdin after the sandbox preflight; do not use the environment",
    )
    args = parser.parse_args()
    api_key_provider = None
    if args.api_key_stdin:
        os.environ.pop("GROQ_API_KEY", None)

        def read_api_key_stdin() -> str:
            line = sys.stdin.readline(MAX_API_KEY_STDIN_BYTES + 2)
            if (
                not line.endswith("\n")
                or len(line) > MAX_API_KEY_STDIN_BYTES + 1
            ):
                raise ValueError("API key stdin must contain one bounded newline-terminated value.")
            api_key = line[:-1].removesuffix("\r")
            if not api_key or any(ord(character) < 32 or ord(character) > 126 for character in api_key):
                raise ValueError("API key stdin contained an invalid value.")
            return api_key

        api_key_provider = read_api_key_stdin
    try:
        result = run_pilot(
            args.output,
            image=args.image,
            docker_binary=args.docker,
            max_requests_total=args.max_requests,
            retry_failed=args.retry_failed,
            retry_interrupted=args.retry_interrupted,
            api_key_provider=api_key_provider,
        )
    except (OSError, ValueError, runner.SandboxUnavailable) as error:
        print(f"Pilot stopped safely: {error}", file=sys.stderr)
        return 2
    print(
        json.dumps(
            {
                "result_artifact": str(args.output.resolve()),
                "request_accounting": result["request_accounting"],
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


if __name__ == "__main__":
    raise SystemExit(main())
