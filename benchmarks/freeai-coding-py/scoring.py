"""Deterministic scoring and route-attribution checks for offline run artifacts."""

from __future__ import annotations

from fractions import Fraction
from typing import Any

from suite import ATTEMPTS_PER_ROUTE, TASKS, Task

ROUTE_FIELDS = ("route_id", "provider_id", "provider_model_id")


def _round_half_up(value: Fraction) -> int:
    return (2 * value.numerator + value.denominator) // (2 * value.denominator)


def _valid_count(passed: Any, total: Any, expected: int) -> bool:
    return (
        isinstance(passed, int)
        and not isinstance(passed, bool)
        and isinstance(total, int)
        and not isinstance(total, bool)
        and total == expected
        and 0 <= passed <= total
    )


def _valid_failure_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _coverage(
    observed: int,
    expected: int,
    tasks_observed: int,
    tasks_expected: int,
) -> dict[str, int]:
    return {
        "observed": observed,
        "expected": expected,
        "tasks_observed": tasks_observed,
        "tasks_expected": tasks_expected,
    }


def _has_complete_task_counts(result: Any, task: Task) -> bool:
    return (
        isinstance(result, dict)
        and result.get("sandbox_status") == "complete"
        and _valid_count(
            result.get("public_passed"),
            result.get("public_total"),
            len(task.public_cases),
        )
        and _valid_count(
            result.get("hidden_passed"),
            result.get("hidden_total"),
            len(task.hidden_cases),
        )
        and _valid_failure_count(result.get("execution_failures"))
    )


def score_attempt(
    task_results: dict[str, dict[str, Any]],
    tasks: tuple[Task, ...] = TASKS,
) -> dict[str, Any]:
    """Score one attempt; incomplete or infrastructure-failed coverage is unscored."""
    task_ids = {task.id for task in tasks}
    expected_cases = sum(
        len(task.public_cases) + len(task.hidden_cases) for task in tasks
    )
    tasks_observed = 0
    observed_cases = 0
    execution_failures = 0
    weighted_score = Fraction(0, 1)

    if not isinstance(task_results, dict):
        return {
            "status": "coverage_incomplete",
            "score_bps": None,
            "coverage": _coverage(0, expected_cases, 0, len(tasks)),
            "execution_failures": 0,
        }

    observed_ids = set(task_results)
    if observed_ids != task_ids:
        observed_tasks = [
            task
            for task in tasks
            if _has_complete_task_counts(task_results.get(task.id), task)
        ]
        return {
            "status": "coverage_incomplete",
            "score_bps": None,
            "coverage": _coverage(
                sum(len(task.public_cases) + len(task.hidden_cases) for task in observed_tasks),
                expected_cases,
                len(observed_tasks),
                len(tasks),
            ),
            "execution_failures": 0,
        }

    for task in tasks:
        result = task_results[task.id]
        if not isinstance(result, dict) or result.get("sandbox_status") != "complete":
            return {
                "status": "coverage_incomplete",
                "score_bps": None,
                "coverage": _coverage(observed_cases, expected_cases, tasks_observed, len(tasks)),
                "execution_failures": execution_failures,
            }

        public_expected = len(task.public_cases)
        hidden_expected = len(task.hidden_cases)
        if not (
            _valid_count(
                result.get("public_passed"),
                result.get("public_total"),
                public_expected,
            )
            and _valid_count(
                result.get("hidden_passed"),
                result.get("hidden_total"),
                hidden_expected,
            )
        ):
            return {
                "status": "coverage_incomplete",
                "score_bps": None,
                "coverage": _coverage(observed_cases, expected_cases, tasks_observed, len(tasks)),
                "execution_failures": execution_failures,
            }

        failures = result.get("execution_failures")
        if not _valid_failure_count(failures):
            return {
                "status": "coverage_incomplete",
                "score_bps": None,
                "coverage": _coverage(observed_cases, expected_cases, tasks_observed, len(tasks)),
                "execution_failures": execution_failures,
            }
        observed_cases += public_expected + hidden_expected
        tasks_observed += 1
        execution_failures += failures

        passed = result["public_passed"] + result["hidden_passed"]
        total = public_expected + hidden_expected
        weighted_score += Fraction(task.weight * passed, total)

    return {
        "status": "complete",
        "score_bps": _round_half_up(weighted_score),
        "coverage": _coverage(observed_cases, expected_cases, tasks_observed, len(tasks)),
        "execution_failures": execution_failures,
    }


def score_route(
    route: dict[str, Any],
    attempts: list[dict[str, Any]],
    tasks: tuple[Task, ...] = TASKS,
    expected_attempts: int = ATTEMPTS_PER_ROUTE,
) -> dict[str, Any]:
    """Aggregate exact route attempts without turning access failures into scores."""
    route_identity = {
        field: route.get(field) if isinstance(route, dict) else None
        for field in ROUTE_FIELDS
    }
    if any(not isinstance(value, str) or not value for value in route_identity.values()):
        return {
            "route": route_identity,
            "status": "attribution_error",
            "score_bps": None,
            "access_failures": [],
            "attempt_scores_bps": [],
        }

    for attempt in attempts:
        if not isinstance(attempt, dict):
            return {
                "route": route_identity,
                "status": "attribution_error",
                "score_bps": None,
                "access_failures": [],
                "attempt_scores_bps": [],
            }
        observed_route = attempt.get("route", {})
        attempt_number = attempt.get("attempt")
        if (
            not isinstance(observed_route, dict)
            or any(
                observed_route.get(field) != route_identity[field]
                for field in ROUTE_FIELDS
            )
            or not isinstance(attempt_number, int)
            or isinstance(attempt_number, bool)
        ):
            return {
                "route": route_identity,
                "status": "attribution_error",
                "score_bps": None,
                "access_failures": [],
                "attempt_scores_bps": [],
            }

    attempt_numbers = [attempt.get("attempt") for attempt in attempts]
    if (
        len(attempts) != expected_attempts
        or set(attempt_numbers) != set(range(1, expected_attempts + 1))
    ):
        return {
            "route": route_identity,
            "status": "coverage_incomplete",
            "score_bps": None,
            "access_failures": [],
            "attempt_scores_bps": [],
        }

    access_not_run = [
        attempt["attempt"]
        for attempt in attempts
        if attempt.get("access_status") == "not_run"
    ]
    access_failures = [
        {
            "attempt": attempt["attempt"],
            "status": attempt.get("access_status"),
        }
        for attempt in attempts
        if attempt.get("access_status") not in ("success", "not_run")
    ]
    if access_failures:
        return {
            "route": route_identity,
            "status": "access_failure",
            "score_bps": None,
            "access_failures": access_failures,
            "attempt_scores_bps": [],
        }
    if access_not_run:
        return {
            "route": route_identity,
            "status": (
                "access_not_run"
                if len(access_not_run) == len(attempts)
                else "access_incomplete"
            ),
            "score_bps": None,
            "access_failures": [],
            "access_not_run_attempts": access_not_run,
            "attempt_scores_bps": [],
        }

    attempt_scores: list[int] = []
    for attempt in sorted(attempts, key=lambda item: item["attempt"]):
        scored = score_attempt(attempt.get("task_results", {}), tasks)
        if scored["status"] != "complete":
            return {
                "route": route_identity,
                "status": "coverage_incomplete",
                "score_bps": None,
                "access_failures": [],
                "attempt_scores_bps": attempt_scores,
            }
        attempt_scores.append(scored["score_bps"])

    return {
        "route": route_identity,
        "status": "complete",
        "score_bps": _round_half_up(Fraction(sum(attempt_scores), len(attempt_scores))),
        "access_failures": [],
        "attempt_scores_bps": attempt_scores,
    }


def rank_routes(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Dense-rank complete results; non-scorable routes remain visibly unranked."""
    complete = sorted(
        (result for result in results if result.get("status") == "complete"),
        key=lambda result: (
            -result["score_bps"],
            result["route"]["route_id"],
        ),
    )
    ranked: list[dict[str, Any]] = []
    previous_score: int | None = None
    rank = 0
    for result in complete:
        score = result["score_bps"]
        if score != previous_score:
            rank += 1
            previous_score = score
        ranked.append({**result, "rank": rank})

    unranked = [
        {**result, "rank": None}
        for result in results
        if result.get("status") != "complete"
    ]
    return ranked + sorted(
        unranked,
        key=lambda result: result.get("route", {}).get("route_id", ""),
    )
