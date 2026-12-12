"""Versioned, original Python coding tasks for the offline pilot."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

SUITE_ID = "freeai-coding-py"
SUITE_VERSION = "1.0.0"
PYTHON_VERSION = "3.12"
ATTEMPTS_PER_ROUTE = 3


@dataclass(frozen=True)
class TestCase:
    input: dict[str, Any]
    expected: Any


@dataclass(frozen=True)
class Task:
    id: str
    weight: int
    prompt: str
    public_cases: tuple[TestCase, ...]
    hidden_cases: tuple[TestCase, ...]


TASKS: tuple[Task, ...] = (
    Task(
        id="merge_intervals",
        weight=1000,
        prompt=(
            "Implement `solve(data)` where data has `intervals`, a list of "
            "two-integer half-open intervals [start, end] with start <= end. "
            "Return sorted, non-overlapping intervals. Merge overlapping or "
            "touching intervals (the next start may equal the current end). "
            "Ignore zero-length intervals. Return [] for no remaining intervals."
        ),
        public_cases=(
            TestCase(
                {"intervals": [[8, 10], [1, 3], [2, 6], [10, 12]]},
                [[1, 6], [8, 12]],
            ),
            TestCase({"intervals": [[4, 4], [1, 2]]}, [[1, 2]]),
        ),
        hidden_cases=(
            TestCase({"intervals": []}, []),
            TestCase(
                {"intervals": [[-4, -1], [-2, 0], [2, 3], [3, 3]]},
                [[-4, 0], [2, 3]],
            ),
        ),
    ),
    Task(
        id="stable_top_k",
        weight=1000,
        prompt=(
            "Implement `solve(data)` for `data = {items, k}`. Each item is an "
            "object with a numeric `score`. Return at most k original item "
            "objects sorted by descending score. Preserve input order when "
            "scores tie. A non-positive k returns []."
        ),
        public_cases=(
            TestCase(
                {
                    "items": [
                        {"id": "a", "score": 4},
                        {"id": "b", "score": 7},
                        {"id": "c", "score": 7},
                    ],
                    "k": 2,
                },
                [{"id": "b", "score": 7}, {"id": "c", "score": 7}],
            ),
            TestCase({"items": [{"id": "a", "score": 1}], "k": 0}, []),
        ),
        hidden_cases=(
            TestCase(
                {
                    "items": [
                        {"id": "x", "score": -1},
                        {"id": "y", "score": 3},
                        {"id": "z", "score": 0},
                    ],
                    "k": 5,
                },
                [
                    {"id": "y", "score": 3},
                    {"id": "z", "score": 0},
                    {"id": "x", "score": -1},
                ],
            ),
            TestCase({"items": [], "k": 3}, []),
        ),
    ),
    Task(
        id="dedupe_preserving_order",
        weight=800,
        prompt=(
            "Implement `solve(data)` for `data = {values}` where values is a "
            "list of strings. Return each distinct string once, keeping the "
            "first occurrence and the original order. Comparisons are case-sensitive."
        ),
        public_cases=(
            TestCase(
                {"values": ["red", "blue", "red", "green", "blue"]},
                ["red", "blue", "green"],
            ),
            TestCase({"values": []}, []),
        ),
        hidden_cases=(
            TestCase({"values": ["", "a", "", "A"]}, ["", "a", "A"]),
            TestCase({"values": ["same"]}, ["same"]),
        ),
    ),
    Task(
        id="normalize_csv_headers",
        weight=1000,
        prompt=(
            "Implement `solve(data)` for `data = {headers}`. Normalize each "
            "header by trimming it, lowercasing it, replacing every run of "
            "non-ASCII letters or digits with `_`, and trimming leading or "
            "trailing `_`. An empty normalized header becomes `column_N` using "
            "its 1-based input position. Make duplicates unique by appending "
            "`_2`, `_3`, etc. in input order. Return the normalized list."
        ),
        public_cases=(
            TestCase(
                {"headers": [" User ID ", "User-ID", "", "user_id"]},
                ["user_id", "user_id_2", "column_3", "user_id_3"],
            ),
            TestCase({"headers": ["Name", "Email"]}, ["name", "email"]),
        ),
        hidden_cases=(
            TestCase(
                {"headers": ["A  B", "a_b", "A...B", "!!!"]},
                ["a_b", "a_b_2", "a_b_3", "column_4"],
            ),
            TestCase({"headers": []}, []),
        ),
    ),
    Task(
        id="retry_delays",
        weight=800,
        prompt=(
            "Implement `solve(data)` for `data = {retries, base_seconds, "
            "max_seconds}`. Return one delay per retry. Delay i is "
            "`min(base_seconds * 2**i, max_seconds)`, starting with i=0. "
            "All inputs are non-negative integers; retries is at most 100."
        ),
        public_cases=(
            TestCase(
                {"retries": 5, "base_seconds": 2, "max_seconds": 9},
                [2, 4, 8, 9, 9],
            ),
            TestCase(
                {"retries": 0, "base_seconds": 3, "max_seconds": 10},
                [],
            ),
        ),
        hidden_cases=(
            TestCase(
                {"retries": 4, "base_seconds": 0, "max_seconds": 8},
                [0, 0, 0, 0],
            ),
            TestCase(
                {"retries": 3, "base_seconds": 7, "max_seconds": 4},
                [4, 4, 4],
            ),
        ),
    ),
    Task(
        id="redact_secrets",
        weight=1000,
        prompt=(
            "Implement `solve(data)` for `data = {text}`. In the text, replace "
            "the value of each case-insensitive `api_key`, `api-key`, `apikey`, "
            "`token`, or `secret` assignment followed by `:` or `=` with "
            "`[REDACTED]`. Preserve the key spelling, whitespace, and separator. "
            "A value ends at whitespace, comma, or semicolon. Return the redacted string."
        ),
        public_cases=(
            TestCase(
                {"text": "api_key = abc123, mode=fast"},
                "api_key = [REDACTED], mode=fast",
            ),
            TestCase(
                {"text": "Token:xyz; secret = keep?"},
                "Token:[REDACTED]; secret = [REDACTED]",
            ),
        ),
        hidden_cases=(
            TestCase(
                {"text": "not_secret=x APIKEY: qwerty token=one"},
                "not_secret=x APIKEY: [REDACTED] token=[REDACTED]",
            ),
            TestCase({"text": "nothing sensitive here"}, "nothing sensitive here"),
        ),
    ),
    Task(
        id="group_event_counts",
        weight=800,
        prompt=(
            "Implement `solve(data)` for `data = {events}`. Each event is an "
            "object with a string `type`. Return an object mapping each distinct "
            "type to its count. An empty list returns {}."
        ),
        public_cases=(
            TestCase(
                {"events": [{"type": "push"}, {"type": "pull"}, {"type": "push"}]},
                {"push": 2, "pull": 1},
            ),
            TestCase({"events": []}, {}),
        ),
        hidden_cases=(
            TestCase(
                {"events": [{"type": ""}, {"type": "x"}, {"type": ""}]},
                {"": 2, "x": 1},
            ),
            TestCase({"events": [{"type": "build"}]}, {"build": 1}),
        ),
    ),
    Task(
        id="validate_config",
        weight=1000,
        prompt=(
            "Implement `solve(data)` for `data = {config}`. Validate exactly "
            "these fields: `timeout_seconds` must be an integer but not a boolean "
            "from 1 through 300; `retries` must be an integer but not a boolean "
            "from 0 through 10; `allowed_hosts` must be a list of non-empty "
            "strings after trimming. Report missing, invalid, or extra field "
            "names as a sorted, unique list in `errors`. Return "
            "`{valid: errors_is_empty, errors: [...]}`. Do not normalize input."
        ),
        public_cases=(
            TestCase(
                {
                    "config": {
                        "timeout_seconds": 30,
                        "retries": 2,
                        "allowed_hosts": ["api.example.com"],
                    }
                },
                {"valid": True, "errors": []},
            ),
            TestCase(
                {
                    "config": {
                        "timeout_seconds": 0,
                        "retries": 11,
                        "allowed_hosts": ["ok", " "],
                    }
                },
                {"valid": False, "errors": ["allowed_hosts", "retries", "timeout_seconds"]},
            ),
        ),
        hidden_cases=(
            TestCase(
                {
                    "config": {
                        "timeout_seconds": True,
                        "retries": False,
                        "allowed_hosts": [],
                        "extra": 1,
                    }
                },
                {
                    "valid": False,
                    "errors": ["extra", "retries", "timeout_seconds"],
                },
            ),
            TestCase(
                {"config": {"timeout_seconds": 2, "retries": 0}},
                {"valid": False, "errors": ["allowed_hosts"]},
            ),
        ),
    ),
    Task(
        id="paginate_records",
        weight=800,
        prompt=(
            "Implement `solve(data)` for `data = {items, offset, limit}`. "
            "Return `items[offset:offset+limit]` and `next_offset`. Set "
            "`next_offset` to offset plus the number of returned items when more "
            "items remain, otherwise null. Offset and limit are non-negative integers."
        ),
        public_cases=(
            TestCase(
                {"items": ["a", "b", "c", "d"], "offset": 1, "limit": 2},
                {"items": ["b", "c"], "next_offset": 3},
            ),
            TestCase(
                {"items": ["a"], "offset": 0, "limit": 5},
                {"items": ["a"], "next_offset": None},
            ),
        ),
        hidden_cases=(
            TestCase(
                {"items": [1, 2], "offset": 5, "limit": 2},
                {"items": [], "next_offset": None},
            ),
            TestCase(
                {"items": ["x", "y"], "offset": 0, "limit": 0},
                {"items": [], "next_offset": 0},
            ),
        ),
    ),
    Task(
        id="bounded_lru_cache",
        weight=1800,
        prompt=(
            "Implement `solve(data)` for `data = {capacity, operations}`. "
            "Operations are `{op: 'set', key, value}` or `{op: 'get', key}`. "
            "A get returns the stored value or null and marks a hit as most "
            "recently used. Setting an existing key replaces its value and marks "
            "it most recently used. When a set exceeds capacity, evict the least "
            "recently used entry. Capacity zero stores nothing. Return the list "
            "of values returned by get operations, in operation order."
        ),
        public_cases=(
            TestCase(
                {
                    "capacity": 2,
                    "operations": [
                        {"op": "set", "key": "a", "value": 1},
                        {"op": "set", "key": "b", "value": 2},
                        {"op": "get", "key": "a"},
                        {"op": "set", "key": "c", "value": 3},
                        {"op": "get", "key": "b"},
                        {"op": "get", "key": "c"},
                    ],
                },
                [1, None, 3],
            ),
            TestCase(
                {
                    "capacity": 1,
                    "operations": [
                        {"op": "set", "key": "x", "value": 1},
                        {"op": "set", "key": "x", "value": 2},
                        {"op": "get", "key": "x"},
                    ],
                },
                [2],
            ),
        ),
        hidden_cases=(
            TestCase(
                {
                    "capacity": 0,
                    "operations": [
                        {"op": "set", "key": "a", "value": 9},
                        {"op": "get", "key": "a"},
                    ],
                },
                [None],
            ),
            TestCase(
                {
                    "capacity": 2,
                    "operations": [
                        {"op": "set", "key": "a", "value": 1},
                        {"op": "set", "key": "b", "value": 2},
                        {"op": "get", "key": "a"},
                        {"op": "set", "key": "c", "value": 3},
                        {"op": "get", "key": "a"},
                        {"op": "get", "key": "b"},
                    ],
                },
                [1, 1, None],
            ),
        ),
    ),
)

TASK_BY_ID = {task.id: task for task in TASKS}

if len(TASKS) != 10:
    raise ValueError("freeai-coding-py/1.0.0 must contain exactly 10 tasks")
if sum(task.weight for task in TASKS) != 10_000:
    raise ValueError("task weights must sum to 10,000 basis points")
