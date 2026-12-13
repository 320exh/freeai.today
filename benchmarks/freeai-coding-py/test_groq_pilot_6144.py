from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import groq_pilot
import groq_pilot_6144 as pilot
from suite import TASKS


FIXTURE_DIRECTORY = Path(__file__).with_name("fixtures") / "groq_responses"
API_KEY = "offline-protocol-dummy-key"
IMAGE = "python:3.12-slim@sha256:" + ("a" * 64)
IMAGE_ID = "sha256:" + ("b" * 64)
ONE_REQUEST_WINDOW_PRIOR_TOKENS = (
    pilot.FREE_PLAN_TPD
    - pilot.SAFETY_MARGIN_TOKENS
    - pilot.RESERVED_TOKENS_PER_REQUEST
)


class FakeResponse:
    def __init__(
        self,
        payload: dict,
        *,
        status: int = 200,
        headers: dict | None = None,
    ) -> None:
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


def fake_clock():
    current = [10_000.0]

    def now() -> float:
        return current[0]

    def sleep(seconds: float) -> None:
        current[0] += seconds

    return now, sleep


class GroqPilot6144Tests(unittest.TestCase):
    def test_protocol_changes_only_the_completion_cap_and_keeps_both_exact_routes(
        self,
    ) -> None:
        prompt = next(task.prompt for task in TASKS if task.id == "validate_config")

        def capture_payload(module, model_id: str) -> dict:
            captured: list[dict] = []

            def opener(request, timeout):
                self.assertEqual(timeout, module.REQUEST_TIMEOUT_SECONDS)
                captured.append(json.loads(request.data.decode("utf-8")))
                return FakeResponse(fixture_payload("success.json"))

            result = module._completion_request(
                model_id,
                prompt,
                API_KEY,
                opener=opener,
                now=1_000.0,
            )
            self.assertEqual(result.status, "success")
            self.assertEqual(len(captured), 1)
            return captured[0]

        original = capture_payload(groq_pilot, "openai/gpt-oss-120b")
        candidate = capture_payload(pilot.engine, "openai/gpt-oss-120b")
        changed = {
            key
            for key in original.keys() | candidate.keys()
            if original.get(key) != candidate.get(key)
        }

        self.assertEqual(changed, {"max_completion_tokens"})
        self.assertEqual(original["max_completion_tokens"], 3072)
        self.assertEqual(candidate["max_completion_tokens"], 6144)
        twenty_b = capture_payload(pilot.engine, "openai/gpt-oss-20b")
        self.assertEqual(
            pilot.engine.MODEL_IDS,
            ("openai/gpt-oss-120b", "openai/gpt-oss-20b"),
        )
        self.assertEqual(
            [route["provider_model_id"] for route in pilot.engine.ROUTES],
            ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
        )
        self.assertEqual(
            candidate["messages"][1]["content"],
            original["messages"][1]["content"],
        )
        self.assertEqual(candidate["reasoning_effort"], "high")
        self.assertIs(candidate["include_reasoning"], False)
        self.assertEqual(candidate["response_format"], original["response_format"])
        self.assertIs(candidate["response_format"]["json_schema"]["strict"], True)
        self.assertEqual(twenty_b["model"], "openai/gpt-oss-20b")
        self.assertEqual(twenty_b["max_completion_tokens"], 6144)
        self.assertEqual(twenty_b["messages"], candidate["messages"])
        self.assertEqual(twenty_b["response_format"], candidate["response_format"])

    def test_offline_preflight_reports_two_slots_without_network_activity(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "new-run.json"
            with (
                patch.object(pilot, "_verify_source_commit"),
                patch.object(pilot, "_verify_clean_protocol_inputs"),
                patch.object(
                    pilot.engine.runner,
                    "ensure_image_available",
                    return_value=IMAGE_ID,
                ),
            ):
                result = pilot.preflight(
                    output=output,
                    repo_root=Path(__file__).resolve().parents[2],
                    source_commit="a" * 40,
                    image=IMAGE,
                    quota_window_id="recorded-activity-window",
                    confirmed_prior_tokens=173_568,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    require_windows_curl=False,
                )

        self.assertEqual(result["offline_preflight"], "PASS")
        self.assertEqual(result["requests_remaining_in_window"], 2)
        self.assertTrue(result["ready_for_request"])
        self.assertEqual(result["network_calls"], 0)

    def test_quota_budget_includes_retry_reservations_and_one_request_margin(
        self,
    ) -> None:
        self.assertEqual(pilot.RESERVED_TOKENS_PER_REQUEST, 7680)
        self.assertEqual(pilot._window_request_limit(0), 25)
        self.assertEqual(pilot._window_request_limit(173_568), 2)
        self.assertEqual(
            pilot._window_request_limit(ONE_REQUEST_WINDOW_PRIOR_TOKENS),
            1,
        )
        self.assertEqual(
            pilot.MAX_REQUESTS_PER_MODEL * pilot.RESERVED_TOKENS_PER_REQUEST,
            322_560,
        )
        self.assertGreater(
            30 * pilot.RESERVED_TOKENS_PER_REQUEST,
            pilot.FREE_PLAN_TPD,
        )
        self.assertEqual(
            pilot.MAX_REQUESTS_TOTAL * pilot.RESERVED_TOKENS_PER_REQUEST,
            645_120,
        )

    def test_focused_check_is_two_one_shot_routes_and_stays_unranked(self) -> None:
        calls: list[dict] = []

        def opener(request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("success.json"))

        evaluation = {
            "public_passed": 2,
            "public_total": 2,
            "hidden_passed": 2,
            "hidden_total": 2,
            "sandbox_status": "complete",
            "execution_failures": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "focused.json"
            now, sleep = fake_clock()
            with (
                patch.object(
                    pilot.engine.runner,
                    "ensure_image_available",
                    return_value=IMAGE_ID,
                ),
                patch.object(
                    pilot.engine.runner,
                    "evaluate_task",
                    return_value=evaluation,
                ) as grader,
            ):
                result = pilot.run_focused_check(
                    output,
                    image=IMAGE,
                    quota_window_id="focused-window",
                    confirmed_prior_tokens=173_568,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    opener=opener,
                    clock=now,
                    sleeper=sleep,
                )

        self.assertEqual(len(calls), 2)
        self.assertEqual(
            [call["model"] for call in calls],
            ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
        )
        for call in calls:
            self.assertEqual(call["max_completion_tokens"], 6144)
            self.assertEqual(
                call["messages"][1]["content"],
                next(task.prompt for task in TASKS if task.id == "validate_config"),
            )
            self.assertEqual(call["reasoning_effort"], "high")
            self.assertIs(call["include_reasoning"], False)
            self.assertIs(call["response_format"]["json_schema"]["strict"], True)
        self.assertEqual(grader.call_count, 2)
        self.assertEqual(result["request_accounting"]["total_requests_reserved"], 2)
        self.assertEqual(
            result["quota_window_accounting"]["windows"][0]["tokens_reserved"],
            2 * pilot.RESERVED_TOKENS_PER_REQUEST,
        )
        self.assertEqual(result["ranking"], [])
        self.assertEqual(
            result["ranking_status"],
            "not_ranked_incomplete_or_noncomparable_runs",
        )

    def test_focused_check_resumes_only_unattempted_route(self) -> None:
        calls: list[dict] = []

        def opener(request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("success.json"))

        evaluation = {
            "public_passed": 2,
            "public_total": 2,
            "hidden_passed": 2,
            "hidden_total": 2,
            "sandbox_status": "complete",
            "execution_failures": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "focused-resume.json"
            now, sleep = fake_clock()
            with (
                patch.object(
                    pilot.engine.runner,
                    "ensure_image_available",
                    return_value=IMAGE_ID,
                ),
                patch.object(
                    pilot.engine,
                    "_completion_request",
                    return_value=pilot.engine.ProviderResult(
                        "authentication_failure",
                        http_status=401,
                    ),
                ) as failed_request,
            ):
                partial = pilot.run_focused_check(
                    output,
                    image=IMAGE,
                    quota_window_id="focused-resume-window",
                    confirmed_prior_tokens=173_568,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    clock=now,
                    sleeper=sleep,
                )

            self.assertEqual(failed_request.call_count, 1)
            self.assertEqual(partial["request_accounting"]["total_requests_reserved"], 1)
            self.assertEqual(
                partial["quota_window_accounting"]["windows"][0][
                    "requests_reserved"
                ],
                1,
            )

            with (
                patch.object(pilot, "_verify_source_commit"),
                patch.object(pilot, "_verify_clean_protocol_inputs"),
                patch.object(
                    pilot.engine.runner,
                    "ensure_image_available",
                    return_value=IMAGE_ID,
                ),
            ):
                check = pilot.preflight(
                    output=output,
                    repo_root=Path(__file__).resolve().parents[2],
                    source_commit="a" * 40,
                    image=IMAGE,
                    quota_window_id="focused-resume-window",
                    confirmed_prior_tokens=173_568,
                    confirm_window_available=True,
                    confirm_new_window=False,
                    required_requests=2,
                    focused_check=True,
                    require_windows_curl=False,
                )

            self.assertEqual(check["requests_remaining_in_window"], 1)
            self.assertEqual(check["required_requests_remaining"], 1)
            self.assertTrue(check["ready_for_request"])
            self.assertFalse(check["focused_check_complete"])

            with (
                patch.object(
                    pilot.engine.runner,
                    "ensure_image_available",
                    return_value=IMAGE_ID,
                ),
                patch.object(
                    pilot.engine.runner,
                    "evaluate_task",
                    return_value=evaluation,
                ),
            ):
                resumed = pilot.run_focused_check(
                    output,
                    image=IMAGE,
                    quota_window_id="focused-resume-window",
                    confirmed_prior_tokens=173_568,
                    confirm_window_available=True,
                    confirm_new_window=False,
                    api_key=API_KEY,
                    opener=opener,
                    clock=now,
                    sleeper=sleep,
                )

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["model"], "openai/gpt-oss-20b")
        self.assertEqual(resumed["request_accounting"]["total_requests_reserved"], 2)
        self.assertEqual(resumed["ranking"], [])

    def test_exhausted_window_pauses_then_resumes_without_losing_success(self) -> None:
        calls: list[dict] = []

        def opener(request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("success.json"))

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "run.json"
            now, sleep = fake_clock()
            with patch.object(
                pilot.engine.runner,
                "ensure_image_available",
                return_value=IMAGE_ID,
            ):
                first = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="window-one",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    opener=opener,
                    clock=now,
                    sleeper=sleep,
                )

                self.assertEqual(len(calls), 1)
                self.assertEqual(
                    first["quota_window_accounting"]["windows"][0][
                        "requests_reserved"
                    ],
                    1,
                )
                self.assertEqual(
                    first["request_accounting"]["total_requests_reserved"],
                    1,
                )
                self.assertEqual(first["ranking"], [])
                state_path = output.with_name("run.state.json")
                state = json.loads(state_path.read_text(encoding="utf-8"))
                first_task = state["models"]["openai/gpt-oss-120b"]["attempts"][0][
                    "tasks"
                ][TASKS[0].id]
                self.assertEqual(first_task["status"], "generated")
                self.assertIsInstance(first_task["code"], str)

                with (
                    patch.object(pilot, "_verify_source_commit"),
                    patch.object(pilot, "_verify_clean_protocol_inputs"),
                    patch.object(
                        pilot.engine.runner,
                        "ensure_image_available",
                        return_value=IMAGE_ID,
                    ),
                ):
                    blocked = pilot.preflight(
                        output=output,
                        repo_root=Path(__file__).resolve().parents[2],
                        source_commit="a" * 40,
                        image=IMAGE,
                        quota_window_id="window-one",
                        confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                        confirm_window_available=True,
                        confirm_new_window=False,
                        require_windows_curl=False,
                    )
                self.assertFalse(blocked["ready_for_request"])
                self.assertEqual(
                    blocked["pause_reason"],
                    "insufficient_confirmed_window_budget",
                )
                self.assertEqual(blocked["network_calls"], 0)

                # A same-window resume is a safe pause, not a second send.
                same_window = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="window-one",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=False,
                    api_key=API_KEY,
                    opener=opener,
                    clock=now,
                    sleeper=sleep,
                )
                self.assertEqual(len(calls), 1)
                self.assertEqual(
                    same_window["request_accounting"]["total_requests_reserved"],
                    1,
                )

                # A new, explicitly confirmed quota window resumes at the next
                # pending task. It does not regenerate the completed first task.
                resumed = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="window-two",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    opener=opener,
                    clock=now,
                    sleeper=sleep,
                )

            self.assertEqual(len(calls), 2)
            self.assertEqual(
                calls[0]["messages"][1]["content"],
                TASKS[0].prompt,
            )
            self.assertEqual(
                calls[1]["messages"][1]["content"],
                TASKS[1].prompt,
            )
            self.assertEqual(
                resumed["request_accounting"]["total_requests_reserved"],
                2,
            )
            self.assertEqual(
                [
                    window["requests_reserved"]
                    for window in resumed["quota_window_accounting"]["windows"]
                ],
                [1, 1],
            )
            self.assertEqual(resumed["ranking"], [])
            self.assertEqual(
                resumed["ranking_status"],
                "not_ranked_incomplete_or_noncomparable_runs",
            )

    def test_retry_is_reserved_once_and_can_resume_in_a_confirmed_window(self) -> None:
        calls: list[dict] = []

        def first_window_opener(request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(
                fixture_payload("rate_limit_429.json"),
                status=429,
                headers={"Retry-After": "1"},
            )

        def next_window_opener(request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls.append(json.loads(request.data.decode("utf-8")))
            return FakeResponse(fixture_payload("success.json"))

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "retry.json"
            now, sleep = fake_clock()
            with patch.object(
                pilot.engine.runner,
                "ensure_image_available",
                return_value=IMAGE_ID,
            ):
                partial = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="retry-window-one",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    opener=first_window_opener,
                    clock=now,
                    sleeper=sleep,
                )
                resumed = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="retry-window-two",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=True,
                    api_key=API_KEY,
                    opener=next_window_opener,
                    clock=now,
                    sleeper=sleep,
                )

            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0]["model"], "openai/gpt-oss-120b")
            self.assertEqual(calls[1]["model"], "openai/gpt-oss-120b")
            state = json.loads(
                output.with_name("retry.state.json").read_text(encoding="utf-8")
            )
            first_task = state["models"]["openai/gpt-oss-120b"]["attempts"][0][
                "tasks"
            ][TASKS[0].id]
            self.assertEqual(
                [request["status"] for request in first_task["requests"]],
                ["rate_limited", "success"],
            )
            self.assertEqual(
                [request["quota_window_id"] for request in first_task["requests"]],
                ["retry-window-one", "retry-window-two"],
            )
            self.assertEqual(
                partial["request_accounting"]["total_requests_reserved"],
                1,
            )
            self.assertEqual(
                resumed["request_accounting"]["total_requests_reserved"],
                2,
            )
            self.assertEqual(
                resumed["quota_window_accounting"]["windows"][1][
                    "tokens_reserved"
                ],
                pilot.RESERVED_TOKENS_PER_REQUEST,
            )

    def test_interrupted_unknown_reservation_is_not_replayed(self) -> None:
        calls = 0

        def interrupted_opener(_request, timeout):
            nonlocal calls
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            calls += 1
            raise KeyboardInterrupt

        def forbidden_replay_opener(_request, timeout):
            self.assertEqual(timeout, pilot.engine.REQUEST_TIMEOUT_SECONDS)
            self.fail("An unresolved request must not be replayed.")

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "interrupted.json"
            now, sleep = fake_clock()
            with patch.object(
                pilot.engine.runner,
                "ensure_image_available",
                return_value=IMAGE_ID,
            ):
                with self.assertRaises(KeyboardInterrupt):
                    pilot.run_protocol(
                        output,
                        image=IMAGE,
                        quota_window_id="interrupted-window",
                        confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                        confirm_window_available=True,
                        confirm_new_window=True,
                        api_key=API_KEY,
                        opener=interrupted_opener,
                        clock=now,
                        sleeper=sleep,
                    )

                state_path = output.with_name("interrupted.state.json")
                saved = json.loads(state_path.read_text(encoding="utf-8"))
                first_task = saved["models"]["openai/gpt-oss-120b"]["attempts"][0][
                    "tasks"
                ][TASKS[0].id]
                self.assertEqual(first_task["requests"][0]["status"], "in_progress")
                self.assertEqual(calls, 1)

                resumed = pilot.run_protocol(
                    output,
                    image=IMAGE,
                    quota_window_id="interrupted-window",
                    confirmed_prior_tokens=ONE_REQUEST_WINDOW_PRIOR_TOKENS,
                    confirm_window_available=True,
                    confirm_new_window=False,
                    api_key=API_KEY,
                    opener=forbidden_replay_opener,
                    clock=now,
                    sleeper=sleep,
                )

            final_state = json.loads(state_path.read_text(encoding="utf-8"))
            first_task = final_state["models"]["openai/gpt-oss-120b"]["attempts"][0][
                "tasks"
            ][TASKS[0].id]
            self.assertEqual(first_task["requests"][0]["status"], "interrupted_unknown")
            self.assertEqual(len(first_task["requests"]), 1)
            self.assertEqual(
                final_state["quota_window_accounting"]["windows"][0][
                    "requests_reserved"
                ],
                1,
            )
            self.assertEqual(
                resumed["request_accounting"]["total_requests_reserved"],
                1,
            )
            self.assertEqual(calls, 1)


if __name__ == "__main__":
    unittest.main()
