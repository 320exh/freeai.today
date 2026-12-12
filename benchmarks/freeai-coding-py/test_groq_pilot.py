from __future__ import annotations

import io
import json
import os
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
