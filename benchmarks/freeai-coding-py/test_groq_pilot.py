from __future__ import annotations

import io
import json
import os
import subprocess
import tempfile
import unittest
import urllib.error
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import groq_pilot
from suite import TASKS

FIXTURE_DIRECTORY = Path(__file__).with_name("fixtures") / "groq_responses"
TEST_API_KEY = "test-key-that-must-never-be-written"
TEST_IMAGE = "python:3.12-slim@sha256:" + ("a" * 64)
TEST_IMAGE_ID = "sha256:" + ("b" * 64)


class FakeResponse:
    def __init__(self, payload: dict, status: int = 200, headers: dict | None = None):
        self.payload = json.dumps(payload).encode("utf-8")
        self.status = status
        self.headers = headers or {}

    def getcode(self) -> int:
        return self.status

    def read(self, _limit: int) -> bytes:
        return self.payload

    def close(self) -> None:
        pass


def fixture_payload(name: str) -> dict:
    return json.loads((FIXTURE_DIRECTORY / name).read_text(encoding="utf-8"))


def fixture_opener(name: str):
    payload = fixture_payload(name)

    def open_fixture(_request, timeout):
        if timeout != groq_pilot.REQUEST_TIMEOUT_SECONDS:
            raise AssertionError("Unexpected request timeout.")
        return FakeResponse(payload)

    return open_fixture


def quota_error_opener(name: str, *, retry_after: str | None = None):
    payload = (FIXTURE_DIRECTORY / name).read_bytes()
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after

    def raise_fixture(_request, timeout):
        if timeout != groq_pilot.REQUEST_TIMEOUT_SECONDS:
            raise AssertionError("Unexpected request timeout.")
        raise urllib.error.HTTPError(
            groq_pilot.API_URL,
            429,
            "Mocked provider error",
            headers,
            io.BytesIO(payload),
        )

    return raise_fixture


def authentication_error_opener(status: int):
    def raise_error(request, timeout):
        if timeout != groq_pilot.REQUEST_TIMEOUT_SECONDS:
            raise AssertionError("Unexpected request timeout.")
        raise urllib.error.HTTPError(
            request.full_url,
            status,
            "Mocked authentication/access failure",
            Message(),
            io.BytesIO(b"{}"),
        )

    return raise_error


def complete_grader_fixture() -> dict:
    """Trusted synthetic grader result for client control-flow tests only."""
    return {
        task.id: {
            "public_passed": len(task.public_cases),
            "public_total": len(task.public_cases),
            "hidden_passed": len(task.hidden_cases),
            "hidden_total": len(task.hidden_cases),
            "sandbox_status": "complete",
            "execution_failures": 0,
        }
        for task in TASKS
    }


class GroqPilotClientTests(unittest.TestCase):
    def test_windows_curl_transport_keeps_auth_on_private_stdin(self) -> None:
        captured = {}
        response_body = (FIXTURE_DIRECTORY / "success.json").read_bytes()

        def fake_curl(command, **kwargs):
            captured["command"] = command
            captured["stdin"] = kwargs["input"]
            captured["environment"] = kwargs["env"]
            self.assertTrue(kwargs["capture_output"])
            self.assertFalse(kwargs["check"])
            self.assertNotIn(TEST_API_KEY, " ".join(command))
            self.assertNotIn("Authorization:", " ".join(command))
            self.assertNotIn("GROQ_API_KEY", kwargs["env"])
            self.assertIn(
                f"header = \"Authorization: Bearer {TEST_API_KEY}\"".encode(),
                kwargs["input"],
            )
            self.assertIn("Content-Type: application/json", command)
            return subprocess.CompletedProcess(
                command,
                0,
                response_body,
                b"__FREEAI_GROQ_CURL_META__200\n\n",
            )

        with (
            patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
            patch("groq_pilot.shutil.which", return_value="/mnt/c/Windows/System32/curl.exe"),
            patch("groq_pilot.subprocess.run", side_effect=fake_curl),
        ):
            result = groq_pilot._completion_request(
                "openai/gpt-oss-120b",
                "Implement a small function.",
                TEST_API_KEY,
                opener=groq_pilot.windows_curl_open,
                now=1_000,
            )

        command = captured["command"]
        self.assertEqual(command[0], "/mnt/c/Windows/System32/curl.exe")
        self.assertEqual(command[1], "--disable")
        self.assertIn("=https", command)
        self.assertEqual(command[command.index("--retry") + 1], "0")
        self.assertNotIn("--location", command)
        self.assertNotIn("--insecure", command)
        self.assertEqual(result.status, "success")
        self.assertEqual(result.code, "def solve(data):\n    return data['value']\n")

    def test_windows_curl_retry_after_metadata_preserves_pilot_pacing(self) -> None:
        quota_body = (FIXTURE_DIRECTORY / "rate_limit_429.json").read_bytes()

        def fake_curl(command, **kwargs):
            self.assertNotIn(TEST_API_KEY, " ".join(command))
            self.assertNotIn("GROQ_API_KEY", kwargs["env"])
            return subprocess.CompletedProcess(
                command,
                0,
                quota_body,
                b"__FREEAI_GROQ_CURL_META__429\n3\n",
            )

        with (
            patch(
                "groq_pilot.shutil.which",
                return_value="/mnt/c/Windows/System32/curl.exe",
            ),
            patch("groq_pilot.subprocess.run", side_effect=fake_curl),
        ):
            result = groq_pilot._completion_request(
                "openai/gpt-oss-20b",
                "Implement a small function.",
                TEST_API_KEY,
                opener=groq_pilot.windows_curl_open,
                now=1_000,
            )

        self.assertEqual(result.status, "rate_limited")
        self.assertEqual(result.http_status, 429)
        self.assertEqual(result.retry_after_seconds, 3)

    def test_windows_curl_captures_only_selected_correlation_headers(self) -> None:
        error_body = json.dumps(
            {
                "error": {
                    "type": "invalid_request_error",
                    "code": "unsupported_parameter",
                    "message": "This provider message must not be retained.",
                }
            }
        ).encode("utf-8")

        def fake_curl(command, **kwargs):
            write_out = command[command.index("--write-out") + 1]
            self.assertIn("%header{x-request-id}", write_out)
            self.assertIn("%header{x-groq-request-id}", write_out)
            return subprocess.CompletedProcess(
                command,
                0,
                error_body,
                b"__FREEAI_GROQ_CURL_META__400\n\nreq_wire-123\n\n",
            )

        with (
            patch(
                "groq_pilot.shutil.which",
                return_value="/mnt/c/Windows/System32/curl.exe",
            ),
            patch("groq_pilot.subprocess.run", side_effect=fake_curl),
        ):
            result = groq_pilot._completion_request(
                "openai/gpt-oss-120b",
                "Implement a small function.",
                TEST_API_KEY,
                opener=groq_pilot.windows_curl_open,
                now=1_000,
            )

        self.assertEqual(result.status, "request_rejected")
        self.assertEqual(result.http_status, 400)
        self.assertEqual(result.provider_error_type, "invalid_request_error")
        self.assertEqual(result.provider_error_code, "unsupported_parameter")
        self.assertEqual(result.correlation_id, "req_wire-123")

    def test_success_fixture_uses_only_documented_allowlisted_settings(self) -> None:
        captured = {}

        def open_fixture(request, timeout):
            captured["url"] = request.full_url
            captured["authorization"] = request.get_header("Authorization")
            captured["timeout"] = timeout
            captured["body"] = json.loads(request.data.decode("utf-8"))
            return FakeResponse(fixture_payload("success.json"))

        result = groq_pilot._completion_request(
            "openai/gpt-oss-120b",
            "Implement a small function.",
            TEST_API_KEY,
            opener=open_fixture,
            now=1_000,
        )

        self.assertEqual(result.status, "success")
        self.assertEqual(result.code, "def solve(data):\n    return data['value']\n")
        self.assertEqual(captured["url"], groq_pilot.API_URL)
        self.assertEqual(captured["authorization"], f"Bearer {TEST_API_KEY}")
        self.assertEqual(captured["timeout"], groq_pilot.REQUEST_TIMEOUT_SECONDS)
        self.assertEqual(captured["body"]["model"], "openai/gpt-oss-120b")
        self.assertEqual(captured["body"]["n"], 1)
        self.assertEqual(captured["body"]["max_completion_tokens"], 3072)
        self.assertEqual(captured["body"]["reasoning_effort"], "high")
        self.assertIs(captured["body"]["include_reasoning"], False)
        self.assertEqual(captured["body"]["temperature"], 1)
        self.assertEqual(captured["body"]["top_p"], 1)
        self.assertEqual(
            captured["body"]["response_format"]["type"],
            "json_schema",
        )
        self.assertNotIn("reasoning_format", captured["body"])
        self.assertEqual(result.prompt_tokens, 211)
        self.assertEqual(result.completion_tokens, 24)

    def test_model_allowlist_and_prompt_reservation_fail_closed(self) -> None:
        for model_id in groq_pilot.MODEL_IDS:
            result = groq_pilot._completion_request(
                model_id,
                "A small task.",
                TEST_API_KEY,
                opener=fixture_opener("success.json"),
                now=1_000,
            )
            self.assertEqual(result.status, "success")

        with self.assertRaisesRegex(ValueError, "only supports"):
            groq_pilot._completion_request(
                "openai/other-model",
                "Task.",
                TEST_API_KEY,
                opener=fixture_opener("success.json"),
            )
        with self.assertRaisesRegex(ValueError, "input-token budget"):
            groq_pilot._completion_request(
                "openai/gpt-oss-20b",
                "x" * groq_pilot.RESERVED_INPUT_TOKENS,
                TEST_API_KEY,
                opener=fixture_opener("success.json"),
            )

    def test_quota_and_rate_limit_fixtures_are_not_code_failures(self) -> None:
        quota = groq_pilot._completion_request(
            "openai/gpt-oss-20b",
            "Task.",
            TEST_API_KEY,
            opener=quota_error_opener("quota_429.json"),
            now=1_000,
        )
        limited = groq_pilot._completion_request(
            "openai/gpt-oss-20b",
            "Task.",
            TEST_API_KEY,
            opener=quota_error_opener(
                "rate_limit_429.json",
                retry_after="2",
            ),
            now=1_000,
        )
        self.assertEqual(quota.status, "quota_exhausted")
        self.assertFalse(quota.retriable)
        self.assertEqual(limited.status, "rate_limited")
        self.assertTrue(limited.retriable)
        self.assertEqual(limited.retry_after_seconds, 2)
        self.assertIsNone(quota.code)
        self.assertIsNone(limited.code)

    def test_server_failure_is_a_provider_status_not_a_code_failure(self) -> None:
        result = groq_pilot._completion_request(
            "openai/gpt-oss-20b",
            "Task.",
            TEST_API_KEY,
            opener=lambda *_args, **_kwargs: FakeResponse(
                fixture_payload("provider_500.json"),
                status=500,
            ),
            now=1_000,
        )
        self.assertEqual(result.status, "provider_failure")
        self.assertTrue(result.retriable)
        self.assertEqual(result.http_status, 500)
        self.assertIsNone(result.code)

    def test_400_diagnostics_are_allowlisted_and_exclude_raw_error_content(self) -> None:
        raw_body = json.dumps(
            {
                "error": {
                    "type": "invalid_request_error",
                    "code": "unsupported_parameter",
                    "message": "Bearer sensitive-value and generated code must not persist",
                }
            }
        ).encode("utf-8")
        headers = Message()
        headers["X-Request-Id"] = "req_safe-123"

        result = groq_pilot._error_status(400, headers, raw_body, now=1_000)
        state = groq_pilot._new_state({})
        task_state = state["models"]["openai/gpt-oss-120b"]["attempts"][0][
            "tasks"
        ]["normalize_csv_headers"]
        request_record = {
            "reserved_tokens": groq_pilot.RESERVED_TOKENS_PER_REQUEST,
        }
        groq_pilot._apply_provider_result(request_record, task_state, result)
        task_state["requests"].append(request_record)

        self.assertEqual(request_record["provider_error_type"], "invalid_request_error")
        self.assertEqual(request_record["provider_error_code"], "unsupported_parameter")
        self.assertEqual(request_record["correlation_id"], "req_safe-123")
        self.assertEqual(task_state["status"], "request_rejected")
        serialized_diagnostics = json.dumps(request_record)
        self.assertNotIn("sensitive-value", serialized_diagnostics)
        self.assertNotIn("generated code", serialized_diagnostics)
        self.assertNotIn("message", request_record)
        self.assertNotIn("raw_body", request_record)
        artifact_request = groq_pilot._route_artifact(
            "openai/gpt-oss-120b",
            state["models"]["openai/gpt-oss-120b"],
        )["attempts"][0]["tasks"]["normalize_csv_headers"]["requests"][0]
        self.assertEqual(
            {
                "provider_error_type": artifact_request["provider_error_type"],
                "provider_error_code": artifact_request["provider_error_code"],
                "correlation_id": artifact_request["correlation_id"],
            },
            {
                "provider_error_type": "invalid_request_error",
                "provider_error_code": "unsupported_parameter",
                "correlation_id": "req_safe-123",
            },
        )
        self.assertNotIn("message", artifact_request)

    def test_unrecognized_error_tokens_and_invalid_ids_are_dropped(self) -> None:
        raw_body = json.dumps(
            {
                "error": {
                    "type": "invalid_request_error; include secret",
                    "code": "customer-token-value",
                    "message": "not retained",
                },
                "x_groq": {"id": "also not a valid id"},
            }
        ).encode("utf-8")
        headers = Message()
        headers["X-Request-Id"] = "invalid id with spaces"
        headers["X-Groq-Request-Id"] = "req_valid-456"

        result = groq_pilot._error_status(400, headers, raw_body, now=1_000)

        self.assertEqual(result.status, "request_rejected")
        self.assertIsNone(result.provider_error_type)
        self.assertIsNone(result.provider_error_code)
        self.assertEqual(result.correlation_id, "req_valid-456")

    def test_documented_groq_body_id_is_validated_as_correlation_id(self) -> None:
        raw_body = json.dumps(
            {
                "error": {"type": "invalid_request_error"},
                "x_groq": {"id": "req_body:0123"},
            }
        ).encode("utf-8")

        result = groq_pilot._error_status(400, Message(), raw_body, now=1_000)

        self.assertEqual(result.correlation_id, "req_body:0123")

    def test_api_key_is_never_persisted_as_a_correlation_id(self) -> None:
        headers = Message()
        headers["X-Request-Id"] = "req_test-key-that-must-never-be-written"

        result = groq_pilot._error_status(
            400,
            headers,
            b'{"error":{"type":"invalid_request_error"}}',
            now=1_000,
            api_key=TEST_API_KEY,
        )

        self.assertIsNone(result.correlation_id)

    def test_state_validation_rejects_unbounded_provider_diagnostics(self) -> None:
        state = groq_pilot._new_state({})
        model_id = "openai/gpt-oss-120b"
        task_state = state["models"][model_id]["attempts"][0]["tasks"][
            "normalize_csv_headers"
        ]
        task_state["requests"].append(
            {
                "status": "request_rejected",
                "reserved_tokens": groq_pilot.RESERVED_TOKENS_PER_REQUEST,
                "provider_error_type": "raw provider message with sensitive text",
            }
        )
        state["request_budget"]["total_reserved"] = 1
        state["request_budget"]["reserved_by_model"][model_id] = 1

        with self.assertRaisesRegex(ValueError, "provider diagnostics"):
            groq_pilot._validate_state(state, {})

    def test_truncated_completion_is_separate_from_candidate_test_failures(self) -> None:
        result = groq_pilot._completion_request(
            "openai/gpt-oss-120b",
            "Task.",
            TEST_API_KEY,
            opener=fixture_opener("truncated.json"),
            now=1_000,
        )
        self.assertEqual(result.status, "truncated_response")
        self.assertIsNone(result.code)

    def test_reported_input_usage_over_reservation_stops_without_grading(self) -> None:
        calls = []

        def open_fixture(request, timeout):
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("input_budget_exceeded.json"))

        current_time = [15_000.0]

        def sleep(seconds: float) -> None:
            current_time[0] += seconds

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "pilot.json"
            with (
                patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
                patch(
                    "groq_pilot.runner.ensure_image_available",
                    return_value=TEST_IMAGE_ID,
                ),
                patch("groq_pilot.runner.evaluate_attempt") as grader,
            ):
                result = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    opener=open_fixture,
                    clock=lambda: current_time[0],
                    sleeper=sleep,
                )

            self.assertEqual(len(calls), 1)
            grader.assert_not_called()
            self.assertEqual(result["request_accounting"]["total_requests_reserved"], 1)
            first_task = result["models"][0]["attempts"][0]["tasks"][TASKS[0].id]
            self.assertEqual(first_task["status"], "token_budget_violation")
            self.assertEqual(first_task["requests"][0]["prompt_tokens"], 1537)
            self.assertEqual(result["ranking"], [])

    def test_401_and_403_stop_before_any_following_request(self) -> None:
        for http_status, expected_status in (
            (401, "authentication_failure"),
            (403, "access_failure"),
        ):
            with self.subTest(http_status=http_status):
                calls = []

                def opener(request, timeout):
                    calls.append(request.full_url)
                    return authentication_error_opener(http_status)(request, timeout)

                with tempfile.TemporaryDirectory() as directory:
                    output = Path(directory) / "pilot.json"
                    with (
                        patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
                        patch(
                            "groq_pilot.runner.ensure_image_available",
                            return_value=TEST_IMAGE_ID,
                        ),
                    ):
                        result = groq_pilot.run_pilot(
                            output,
                            image=TEST_IMAGE,
                            opener=opener,
                            clock=lambda: 30_000.0,
                            sleeper=lambda _seconds: None,
                        )

                request_records = [
                    request
                    for model in result["models"]
                    for attempt in model["attempts"]
                    for task_state in attempt["tasks"].values()
                    for request in task_state["requests"]
                ]
                self.assertEqual(calls, [groq_pilot.API_URL])
                self.assertEqual(len(request_records), 1)
                self.assertEqual(request_records[0]["http_status"], http_status)
                self.assertEqual(request_records[0]["status"], expected_status)
                self.assertEqual(
                    result["models"][0]["attempts"][0]["access_status"],
                    expected_status,
                )
                self.assertEqual(
                    result["request_accounting"]["total_requests_reserved"],
                    1,
                )

    def test_resume_with_saved_403_stops_without_retry_by_default(self) -> None:
        first_calls = []
        unexpected_resume_calls = []

        def first_opener(request, timeout):
            first_calls.append(request.full_url)
            return authentication_error_opener(403)(request, timeout)

        def unexpected_resume_opener(request, timeout):
            unexpected_resume_calls.append(request.full_url)
            return FakeResponse(fixture_payload("success.json"))

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "pilot.json"
            with (
                patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
                patch(
                    "groq_pilot.runner.ensure_image_available",
                    return_value=TEST_IMAGE_ID,
                ),
            ):
                first = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    opener=first_opener,
                    clock=lambda: 40_000.0,
                    sleeper=lambda _seconds: None,
                )
                resumed = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    opener=unexpected_resume_opener,
                    clock=lambda: 40_000.0,
                    sleeper=lambda _seconds: None,
                )

        self.assertEqual(first_calls, [groq_pilot.API_URL])
        self.assertEqual(unexpected_resume_calls, [])
        self.assertEqual(first["request_accounting"]["total_requests_reserved"], 1)
        self.assertEqual(resumed["request_accounting"]["total_requests_reserved"], 1)
        self.assertEqual(
            resumed["models"][0]["attempts"][0]["tasks"][TASKS[0].id]["status"],
            "access_failure",
        )

    def test_retry_reserves_each_request_before_send_and_respects_global_cap(self) -> None:
        calls = []

        def open_fixture(request, timeout):
            calls.append(json.loads(request.data.decode("utf-8")))
            if len(calls) == 1:
                return FakeResponse(
                    fixture_payload("rate_limit_429.json"),
                    status=429,
                    headers={"Retry-After": "3"},
                )
            return FakeResponse(fixture_payload("success.json"))

        current_time = [10_000.0]

        def sleep(seconds: float) -> None:
            current_time[0] += seconds

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "pilot.json"
            with (
                patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
                patch(
                    "groq_pilot.runner.ensure_image_available",
                    return_value=TEST_IMAGE_ID,
                ),
            ):
                result = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    max_requests_total=2,
                    opener=open_fixture,
                    clock=lambda: current_time[0],
                    sleeper=sleep,
                )

            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0]["model"], "openai/gpt-oss-120b")
            state = json.loads(output.with_name("pilot.state.json").read_text())
            first_task = state["models"]["openai/gpt-oss-120b"]["attempts"][0][
                "tasks"
            ][TASKS[0].id]
            self.assertEqual(
                [request["status"] for request in first_task["requests"]],
                ["rate_limited", "success"],
            )
            self.assertEqual(state["request_budget"]["total_reserved"], 2)
            self.assertEqual(result["request_accounting"]["total_requests_reserved"], 2)
            self.assertLessEqual(
                42 * groq_pilot.RESERVED_TOKENS_PER_REQUEST,
                200_000,
            )

    def test_resume_skips_completed_tasks_and_never_persists_the_key(self) -> None:
        first_run_calls = []
        resumed_calls = []

        def first_opener(request, timeout):
            self.assertEqual(timeout, groq_pilot.REQUEST_TIMEOUT_SECONDS)
            request_body = json.loads(request.data.decode("utf-8"))
            first_run_calls.append(request_body)
            if len(first_run_calls) == 2:
                return _raise_as_response(
                    "quota_429.json",
                    request,
                )
            return FakeResponse(fixture_payload("success.json"))

        def resume_opener(request, timeout):
            self.assertEqual(timeout, groq_pilot.REQUEST_TIMEOUT_SECONDS)
            resumed_calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("success.json"))

        current_time = [20_000.0]

        def sleep(seconds: float) -> None:
            current_time[0] += seconds

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "groq-coding-pilot-results.json"
            with (
                patch.dict(os.environ, {"GROQ_API_KEY": TEST_API_KEY}),
                patch(
                    "groq_pilot.runner.ensure_image_available",
                    return_value=TEST_IMAGE_ID,
                ),
                patch(
                    "groq_pilot.runner.evaluate_attempt",
                    side_effect=lambda *_args, **_kwargs: {
                        "task_results": complete_grader_fixture()
                    },
                ) as grader,
            ):
                partial = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    opener=first_opener,
                    clock=lambda: current_time[0],
                    sleeper=sleep,
                )
                self.assertEqual(partial["request_accounting"]["total_requests_reserved"], 2)
                self.assertEqual(partial["ranking_status"], "not_ranked_incomplete_or_noncomparable_runs")
                self.assertEqual(len(grader.call_args_list), 0)

                completed = groq_pilot.run_pilot(
                    output,
                    image=TEST_IMAGE,
                    retry_failed=True,
                    opener=resume_opener,
                    clock=lambda: current_time[0],
                    sleeper=sleep,
                )

            self.assertEqual(len(first_run_calls), 2)
            self.assertTrue(resumed_calls)
            self.assertEqual(first_run_calls[0]["messages"][1]["content"], TASKS[0].prompt)
            self.assertEqual(first_run_calls[1]["messages"][1]["content"], TASKS[1].prompt)
            self.assertEqual(
                resumed_calls[0]["messages"][1]["content"],
                TASKS[1].prompt,
            )
            self.assertEqual(
                sum(
                    request["messages"][1]["content"] == TASKS[0].prompt
                    for request in resumed_calls
                ),
                5,
                "The completed first attempt is skipped; later model/attempts are still run.",
            )
            self.assertEqual(len(grader.call_args_list), 6)
            self.assertEqual(completed["ranking_status"], "complete_comparison_same_suite_and_protocol")
            self.assertEqual(len(completed["ranking"]), 2)
            self.assertEqual(
                completed["request_accounting"]["total_requests_reserved"],
                61,
            )
            self.assertEqual(
                completed["request_accounting"]["requests_and_usage_by_model"][
                    "openai/gpt-oss-120b"
                ]["requests_reserved"],
                31,
            )
            self.assertLessEqual(
                completed["request_accounting"]["total_requests_reserved"],
                groq_pilot.MAX_REQUESTS_TOTAL,
            )

            output_text = output.read_text(encoding="utf-8")
            state_text = output.with_name(
                "groq-coding-pilot-results.state.json"
            ).read_text(encoding="utf-8")
            self.assertNotIn(TEST_API_KEY, output_text)
            self.assertNotIn(TEST_API_KEY, state_text)
            self.assertNotIn("def solve(data)", output_text)
            for path in Path(directory).rglob("*"):
                if path.is_file():
                    self.assertNotIn(TEST_API_KEY.encode(), path.read_bytes())

    def test_grader_preflight_happens_before_key_lookup_or_any_request(self) -> None:
        calls = []

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "pilot.json"
            with (
                patch.dict(os.environ, {}, clear=True),
                patch(
                    "groq_pilot.runner.ensure_image_available",
                    side_effect=groq_pilot.runner.SandboxUnavailable("image missing"),
                ) as preflight,
            ):
                with self.assertRaises(groq_pilot.runner.SandboxUnavailable):
                    groq_pilot.run_pilot(
                        output,
                        image=TEST_IMAGE,
                        opener=lambda *_args, **_kwargs: calls.append("request"),
                    )
            preflight.assert_called_once()
            self.assertEqual(calls, [])

    def test_lock_prevents_two_processes_from_sharing_the_request_budget(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            lock_path = Path(directory) / "pilot.lock"
            with groq_pilot._pilot_lock(lock_path):
                with self.assertRaisesRegex(ValueError, "already holds"):
                    with groq_pilot._pilot_lock(lock_path):
                        self.fail("A second process must not acquire the run lock.")


def _raise_as_response(name: str, request):
    payload = (FIXTURE_DIRECTORY / name).read_bytes()
    headers = Message()
    raise urllib.error.HTTPError(
        request.full_url,
        429,
        "Mocked quota failure",
        headers,
        io.BytesIO(payload),
    )


if __name__ == "__main__":
    unittest.main()
