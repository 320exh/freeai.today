from __future__ import annotations

import json
import unittest
from pathlib import Path

from scoring import rank_routes, score_attempt, score_route
from suite import ATTEMPTS_PER_ROUTE, TASKS

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "scoring.json").read_text(encoding="utf-8")
)


def full_task_results(passed: bool = True) -> dict[str, dict[str, object]]:
    return {
        task.id: {
            "public_passed": len(task.public_cases) if passed else 0,
            "public_total": len(task.public_cases),
            "hidden_passed": len(task.hidden_cases) if passed else 0,
            "hidden_total": len(task.hidden_cases),
            "sandbox_status": "complete",
            "execution_failures": 0 if passed else 1,
        }
        for task in TASKS
    }


def make_attempts(
    route: dict[str, str],
    *,
    access_status: str = "success",
    omit_task: str | None = None,
    all_pass: bool = True,
) -> list[dict[str, object]]:
    attempts = []
    for number in range(1, ATTEMPTS_PER_ROUTE + 1):
        task_results = full_task_results(all_pass)
        if omit_task:
            task_results.pop(omit_task)
        attempts.append(
            {
                "route": route,
                "attempt": number,
                "access_status": access_status,
                "task_results": task_results,
            }
        )
    return attempts


class ScoringTests(unittest.TestCase):
    def test_suite_has_ten_original_tasks_with_fixed_total_weight(self) -> None:
        self.assertEqual(len(TASKS), 10)
        self.assertEqual(sum(task.weight for task in TASKS), 10_000)
        self.assertTrue(all(task.public_cases and task.hidden_cases for task in TASKS))

    def test_full_coverage_scores_and_route_attribution_are_preserved(self) -> None:
        route = FIXTURE["valid_routes"][0]
        result = score_route(route, make_attempts(route))
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["score_bps"], 10_000)
        self.assertEqual(result["route"], route)
        self.assertEqual(result["access_failures"], [])

    def test_equal_scores_receive_the_same_dense_rank(self) -> None:
        routes = FIXTURE["valid_routes"]
        results = [
            score_route(route, make_attempts(route))
            for route in routes
        ]
        ranked = rank_routes(results)
        self.assertEqual([entry["rank"] for entry in ranked], [1, 1])

    def test_missing_task_or_attempt_coverage_is_unscored(self) -> None:
        route = FIXTURE["valid_routes"][0]
        partial_results = full_task_results()
        partial_results.pop(FIXTURE["missing_task_id"])
        partial_score = score_attempt(partial_results)
        self.assertEqual(partial_score["status"], "coverage_incomplete")
        self.assertEqual(
            partial_score["coverage"]["tasks_observed"],
            len(TASKS) - 1,
        )
        self.assertEqual(partial_score["coverage"]["observed"], 36)

        incomplete = score_route(
            route,
            make_attempts(route, omit_task=FIXTURE["missing_task_id"]),
        )
        self.assertEqual(incomplete["status"], "coverage_incomplete")
        self.assertIsNone(incomplete["score_bps"])

        missing_attempt = score_route(route, make_attempts(route)[:-1])
        self.assertEqual(missing_attempt["status"], "coverage_incomplete")
        self.assertIsNone(missing_attempt["score_bps"])

    def test_access_failure_is_reported_separately_and_never_becomes_zero(self) -> None:
        route = FIXTURE["valid_routes"][0]
        result = score_route(
            route,
            make_attempts(
                route,
                access_status=FIXTURE["access_failure_status"],
            ),
        )
        self.assertEqual(result["status"], "access_failure")
        self.assertIsNone(result["score_bps"])
        self.assertEqual(len(result["access_failures"]), ATTEMPTS_PER_ROUTE)
        self.assertEqual(rank_routes([result])[0]["rank"], None)

    def test_offline_artifacts_do_not_claim_route_access_success(self) -> None:
        route = FIXTURE["valid_routes"][0]
        result = score_route(
            route,
            make_attempts(route, access_status="not_run"),
        )
        self.assertEqual(result["status"], "access_not_run")
        self.assertIsNone(result["score_bps"])
        self.assertEqual(result["access_failures"], [])
        self.assertEqual(
            result["access_not_run_attempts"],
            [1, 2, 3],
        )

    def test_provider_route_mismatch_is_rejected_not_relabelled(self) -> None:
        route = FIXTURE["valid_routes"][0]
        wrong_route = {
            **route,
            "provider_id": FIXTURE["wrong_provider_id"],
        }
        result = score_route(route, make_attempts(wrong_route))
        self.assertEqual(result["status"], "attribution_error")
        self.assertIsNone(result["score_bps"])

    def test_boolean_attempt_number_is_rejected_as_invalid_attribution(self) -> None:
        route = FIXTURE["valid_routes"][0]
        attempts = make_attempts(route)
        attempts[0]["attempt"] = True
        result = score_route(route, attempts)
        self.assertEqual(result["status"], "attribution_error")
        self.assertIsNone(result["score_bps"])

    def test_execution_failure_is_a_test_failure_not_an_access_failure(self) -> None:
        task = TASKS[0]
        one_failed_test = {
            task.id: {
                "public_passed": 1,
                "public_total": len(task.public_cases),
                "hidden_passed": len(task.hidden_cases),
                "hidden_total": len(task.hidden_cases),
                "sandbox_status": "complete",
                "execution_failures": 1,
            }
        }
        result = score_attempt(one_failed_test, tasks=(task,))
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["execution_failures"], 1)
        self.assertLess(result["score_bps"], 10_000)

    def test_sandbox_infrastructure_failure_is_incomplete_not_a_zero(self) -> None:
        task_results = full_task_results()
        task_results[TASKS[0].id]["sandbox_status"] = "unavailable"
        result = score_attempt(task_results)
        self.assertEqual(result["status"], "coverage_incomplete")
        self.assertIsNone(result["score_bps"])


if __name__ == "__main__":
    unittest.main()
