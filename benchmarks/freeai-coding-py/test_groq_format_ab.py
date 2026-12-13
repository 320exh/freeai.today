from __future__ import annotations

import io
import json
import tempfile
import unittest
import urllib.error
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import groq_format_ab
import groq_pilot

TEST_API_KEY = "offline-dummy-key-never-persist"
TEST_COMMIT = "a" * 40
RAW_MESSAGE_SENTINEL = "RAW-PROVIDER-MESSAGE-MUST-NOT-PERSIST"
RAW_COMPLETION_SENTINEL = "GENERATED-CODE-MUST-NOT-PERSIST"
FAILED_GENERATION_SENTINEL = "FAILED-GENERATION-MUST-NOT-PERSIST"


class FakeResponse:
    def __init__(
        self,
        body: bytes,
        *,
        status: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self._body = io.BytesIO(body)
        self._status = status
        self.headers = headers or {}

    def getcode(self) -> int:
        return self._status

    def read(self, _limit: int = -1) -> bytes:
        return self._body.read()

    def close(self) -> None:
        self._body.close()


def success_body(code: str = RAW_COMPLETION_SENTINEL, *, extra: dict | None = None) -> bytes:
    decoded = {"code": code}
    if extra:
        decoded.update(extra)
    return json.dumps(
        {
            "choices": [
                {
                    "message": {"content": json.dumps(decoded)},
                    "finish_reason": "stop",
                }
            ],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1},
            "x_groq": {"id": "req_valid-success"},
        }
    ).encode("utf-8")


def error_body(
    *,
    error_type: str = "invalid_request_error",
    code: str | None = None,
    message: str = RAW_MESSAGE_SENTINEL,
    failed_generation: str | None = None,
) -> bytes:
    error: dict[str, str] = {"type": error_type, "message": message}
    if code is not None:
        error["code"] = code
    if failed_generation is not None:
        error["failed_generation"] = failed_generation
    return json.dumps(
        {
            "error": error,
            "x_groq": {"id": "req_valid-error"},
        }
    ).encode("utf-8")


def http_error_opener(status: int, body: bytes, request_id: str):
    def open_error(request, timeout):
        if timeout != groq_pilot.REQUEST_TIMEOUT_SECONDS:
            raise AssertionError("Unexpected request timeout.")
        headers = Message()
        headers["X-Request-Id"] = request_id
        raise urllib.error.HTTPError(
            request.full_url,
            status,
            "Mocked provider rejection",
            headers,
            io.BytesIO(body),
        )

    return open_error


class GroqFormatABTests(unittest.TestCase):
    def test_existing_prompt_requests_json_and_a_b_changes_only_response_format(self) -> None:
        strict, json_object = groq_format_ab._pair_payloads()

        self.assertEqual(strict["model"], "openai/gpt-oss-120b")
        self.assertEqual(strict["messages"], json_object["messages"])
        self.assertEqual(strict["messages"][1]["content"], groq_format_ab._task_prompt())
        self.assertIn("Return a JSON object", strict["messages"][0]["content"])
        self.assertIn("string field named code", strict["messages"][0]["content"])
        self.assertEqual(
            strict["response_format"]["type"],
            "json_schema",
        )
        self.assertIs(strict["response_format"]["json_schema"]["strict"], True)
        self.assertEqual(
            json_object["response_format"],
            {"type": "json_object"},
        )
        strict.pop("response_format")
        json_object.pop("response_format")
        self.assertEqual(strict, json_object)
        self.assertEqual(strict["n"], 1)
        self.assertEqual(strict["max_completion_tokens"], 3072)
        self.assertEqual(strict["reasoning_effort"], "high")
        self.assertIs(strict["include_reasoning"], False)
        self.assertEqual(strict["temperature"], 1)
        self.assertEqual(strict["top_p"], 1)

    def test_success_validation_requires_exactly_one_code_string(self) -> None:
        valid, _ = groq_format_ab._validate_json_code_response(success_body())
        extra_field, _ = groq_format_ab._validate_json_code_response(
            success_body(extra={"debug": "not allowed"})
        )
        missing_code, _ = groq_format_ab._validate_json_code_response(
            json.dumps(
                {
                    "choices": [
                        {
                            "message": {"content": '{"other":"value"}'},
                            "finish_reason": "stop",
                        }
                    ]
                }
            ).encode()
        )
        non_string_code, _ = groq_format_ab._validate_json_code_response(
            json.dumps(
                {
                    "choices": [
                        {
                            "message": {"content": '{"code":12}'},
                            "finish_reason": "stop",
                        }
                    ]
                }
            ).encode()
        )
        not_stopped, _ = groq_format_ab._validate_json_code_response(
            json.dumps(
                {
                    "choices": [
                        {
                            "message": {"content": '{"code":"x"}'},
                            "finish_reason": "length",
                        }
                    ]
                }
            ).encode()
        )

        self.assertTrue(valid)
        self.assertFalse(extra_field)
        self.assertFalse(missing_code)
        self.assertFalse(non_string_code)
        self.assertFalse(not_stopped)

    def test_a_b_reserves_before_send_paces_calls_and_never_saves_completions(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            state_path = Path(directory) / "format-ab.json"
            current = [1000.0]
            start_times: list[float] = []
            sleeps: list[float] = []
            captured_payloads: list[dict] = []
            call_count = [0]

            def opener(request, timeout):
                self.assertEqual(timeout, groq_pilot.REQUEST_TIMEOUT_SECONDS)
                saved = json.loads(state_path.read_text(encoding="utf-8"))
                self.assertEqual(len(saved["reservations"]), call_count[0] + 1)
                self.assertIsNone(saved["reservations"][-1]["outcome"])
                self.assertNotIn(TEST_API_KEY, state_path.read_text(encoding="utf-8"))
                captured_payloads.append(json.loads(request.data.decode("utf-8")))
                self.assertEqual(
                    request.get_header("Authorization"),
                    f"Bearer {TEST_API_KEY}",
                )
                call_count[0] += 1
                start_times.append(current[0])
                return FakeResponse(
                    success_body(),
                    headers={"x-request-id": f"req_test-{call_count[0]}"},
                )

            def sleep(seconds: float) -> None:
                sleeps.append(seconds)
                current[0] += seconds

            result = groq_format_ab.run_ab(
                state_path,
                TEST_COMMIT,
                TEST_API_KEY,
                opener=opener,
                clock=lambda: current[0],
                wall_clock=lambda: 1000.0,
                sleeper=sleep,
            )

            self.assertEqual(call_count[0], 2)
            self.assertEqual(start_times, [1000.0, 1065.0])
            self.assertEqual(sleeps, [65.0])
            self.assertEqual(
                [item["variant"] for item in result["reservations"]],
                ["strict_json_schema", "json_object"],
            )
            self.assertEqual(
                [item["outcome"]["output_validation"] for item in result["reservations"]],
                ["pass", "pass"],
            )
            self.assertEqual(
                [item["outcome"]["http_status"] for item in result["reservations"]],
                [200, 200],
            )
            strict = captured_payloads[0]
            object_mode = captured_payloads[1]
            strict.pop("response_format")
            object_mode.pop("response_format")
            self.assertEqual(strict, object_mode)
            saved_text = state_path.read_text(encoding="utf-8")
            self.assertNotIn(TEST_API_KEY, saved_text)
            self.assertNotIn(RAW_COMPLETION_SENTINEL, saved_text)
            self.assertNotIn(groq_format_ab._task_prompt(), saved_text)
            self.assertNotIn("message", saved_text)
            self.assertNotIn("raw_body", saved_text)

    def test_interruption_after_send_leaves_reserved_slot_and_refuses_replay(self) -> None:
        class SimulatedInterruption(BaseException):
            pass

        with tempfile.TemporaryDirectory() as directory:
            state_path = Path(directory) / "interrupted.json"
            sends = [0]

            def fake_send(_request, timeout):
                self.assertEqual(timeout, groq_pilot.REQUEST_TIMEOUT_SECONDS)
                state = json.loads(state_path.read_text(encoding="utf-8"))
                self.assertEqual(len(state["reservations"]), 1)
                self.assertIsNone(state["reservations"][0]["outcome"])
                sends[0] += 1
                return FakeResponse(success_body())

            original_send = groq_format_ab._send_one

            def interrupt_before_result_write(mode, api_key, *, opener, now):
                outcome = original_send(
                    mode,
                    api_key,
                    opener=opener,
                    now=now,
                )
                self.assertEqual(outcome["http_status"], 200)
                self.assertEqual(outcome["output_validation"], "pass")
                raise SimulatedInterruption()

            with patch(
                "groq_format_ab._send_one",
                side_effect=interrupt_before_result_write,
            ):
                with self.assertRaises(SimulatedInterruption):
                    groq_format_ab.run_ab(
                        state_path,
                        TEST_COMMIT,
                        TEST_API_KEY,
                        opener=fake_send,
                        clock=lambda: 1000.0,
                        wall_clock=lambda: 1000.0,
                        sleeper=lambda _seconds: None,
                    )

            interrupted = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(interrupted["request_cap"], 2)
            self.assertEqual(len(interrupted["reservations"]), 1)
            self.assertIsNone(interrupted["reservations"][0]["outcome"])
            self.assertEqual(sends[0], 1)

            def must_not_send(*_args, **_kwargs):
                self.fail("An unresolved reservation must never be replayed.")

            with self.assertRaises(groq_format_ab.UnresolvedReservationError):
                groq_format_ab.run_ab(
                    state_path,
                    TEST_COMMIT,
                    TEST_API_KEY,
                    opener=must_not_send,
                )
            self.assertEqual(sends[0], 1)
            saved_text = state_path.read_text(encoding="utf-8")
            self.assertNotIn(TEST_API_KEY, saved_text)

    def test_error_artifact_contains_only_fixed_category_and_validated_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            state_path = Path(directory) / "error.json"
            body = error_body(
                code="unsupported_parameter",
                message=f"Unsupported parameter: include_reasoning. {RAW_MESSAGE_SENTINEL}",
                failed_generation=FAILED_GENERATION_SENTINEL,
            )
            calls = [0]

            base_opener = http_error_opener(
                400,
                body,
                "req_fixed-category",
            )

            def opener(request, timeout):
                calls[0] += 1
                return base_opener(request, timeout)

            result = groq_format_ab.run_ab(
                state_path,
                TEST_COMMIT,
                TEST_API_KEY,
                opener=opener,
                clock=lambda: 1000.0,
                wall_clock=lambda: 1000.0,
                sleeper=lambda _seconds: None,
            )

            self.assertEqual(calls[0], 2)
            self.assertEqual(
                result["reservations"][0]["outcome"],
                {
                    "http_status": 400,
                    "error_category": "unsupported_parameter",
                    "correlation_id": "req_fixed-category",
                    "output_validation": "not_applicable",
                },
            )
            saved_text = state_path.read_text(encoding="utf-8")
            for sentinel in (
                TEST_API_KEY,
                RAW_MESSAGE_SENTINEL,
                FAILED_GENERATION_SENTINEL,
                "Unsupported parameter",
            ):
                self.assertNotIn(sentinel, saved_text)
            for reservation in result["reservations"]:
                self.assertEqual(
                    set(reservation["outcome"]),
                    {
                        "http_status",
                        "error_category",
                        "correlation_id",
                        "output_validation",
                    },
                )

    def test_auth_access_rate_limit_and_unexpected_statuses_stop_pair(self) -> None:
        for status, error_type, category in (
            (401, "authentication_error", "authentication"),
            (403, "permission_error", "permission"),
            (429, "rate_limit_error", "rate_limit"),
            (500, "server_error", "server_error"),
            (422, "invalid_request_error", "invalid_request"),
        ):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as directory:
                calls = [0]

                def opener(request, timeout):
                    calls[0] += 1
                    return http_error_opener(
                        status,
                        error_body(error_type=error_type),
                        "req_stop-case",
                    )(request, timeout)

                state = groq_format_ab.run_ab(
                    Path(directory) / "stop.json",
                    TEST_COMMIT,
                    TEST_API_KEY,
                    opener=opener,
                    clock=lambda: 1000.0,
                    wall_clock=lambda: 1000.0,
                    sleeper=lambda _seconds: self.fail("Stopped call must not pace or retry."),
                )
                self.assertEqual(calls[0], 1)
                self.assertEqual(len(state["reservations"]), 1)
                self.assertEqual(
                    state["reservations"][0]["outcome"]["error_category"],
                    category,
                )

    def test_preflight_reports_no_live_access_and_two_call_cap(self) -> None:
        result = groq_format_ab._offline_preflight(TEST_COMMIT)
        self.assertEqual(result["python_version"].split(".")[:2], ["3", "12"])
        self.assertEqual(result["request_cap"], 2)
        self.assertTrue(result["existing_prompt_requests_json"])
        self.assertTrue(result["response_format_only_variable"])
        self.assertEqual(result["automatic_retries"], 0)
        self.assertEqual(result["stop_statuses"], [401, 403, 429])
        self.assertIn("transport_failure", result["also_stop_on"])
        self.assertIn("http_5xx", result["also_stop_on"])
        self.assertFalse(result["grader_invoked"])
        self.assertFalse(result["unresolved_reservations_replayed"])


if __name__ == "__main__":
    unittest.main()
