"""Offline test runner. Candidate Python is executed only inside Docker."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Mapping

from suite import (
    ATTEMPTS_PER_ROUTE,
    PYTHON_VERSION,
    SUITE_ID,
    SUITE_VERSION,
    TASKS,
    Task,
)

SANDBOX_PROCESS_TIMEOUT_SECONDS = 30
PINNED_IMAGE_REFERENCE = re.compile(r"^[^\s@]+@sha256:[0-9a-f]{64}$")
IMAGE_ID = re.compile(r"^sha256:[0-9a-f]{64}$")
SENSITIVE_ENVIRONMENT_NAME = re.compile(
    r"(?:^|_)(?:API_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|SECRET|PASSWORD|"
    r"CREDENTIALS?|AUTHORIZATION|BEARER)(?:_|$)",
    re.IGNORECASE,
)


def sandbox_subprocess_environment(
    source: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Keep credentials out of Docker and grader subprocess environments."""
    environment = dict(os.environ if source is None else source)
    return {
        name: value
        for name, value in environment.items()
        if not SENSITIVE_ENVIRONMENT_NAME.search(name)
    }


class SandboxUnavailable(RuntimeError):
    """The isolated runtime is missing or could not start; this is not a model fail."""


def _docker_path(path: Path) -> str:
    return path.resolve().as_posix()


def build_docker_command(
    source_path: Path,
    sandbox_path: Path,
    image: str,
    docker_binary: str = "docker",
) -> list[str]:
    """Build a no-network, read-only container invocation with no host env mounts."""
    if not PINNED_IMAGE_REFERENCE.fullmatch(image):
        raise ValueError("Sandbox image must be pinned by a sha256 digest.")
    return [
        docker_binary,
        "run",
        "--pull=never",
        "--rm",
        "--interactive",
        "--network=none",
        "--read-only",
        "--memory=256m",
        "--memory-swap=256m",
        "--cpus=1",
        "--pids-limit=32",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,noexec,size=16m",
        "--mount",
        f"type=bind,source={_docker_path(source_path)},target=/work/solution.py,readonly",
        "--mount",
        f"type=bind,source={_docker_path(sandbox_path)},target=/work/sandbox.py,readonly",
        "--workdir=/tmp",
        "--env=PYTHONHASHSEED=0",
        "--env=PYTHONDONTWRITEBYTECODE=1",
        image,
        "python",
        "-I",
        "/work/sandbox.py",
        "/work/solution.py",
    ]


def ensure_image_available(
    image: str,
    docker_binary: str = "docker",
) -> str:
    """Require an existing local image; never pull code or images over the network."""
    if not PINNED_IMAGE_REFERENCE.fullmatch(image):
        raise SandboxUnavailable(
            "Sandbox image must be pinned by a sha256 digest; no pull was attempted."
        )
    try:
        result = subprocess.run(
            [docker_binary, "image", "inspect", "--format", "{{.Id}}", image],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            env=sandbox_subprocess_environment(),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SandboxUnavailable("Docker is unavailable or timed out.") from error
    if result.returncode != 0:
        raise SandboxUnavailable(
            f"Required image {image!r} is not available locally; no pull was attempted."
        )
    image_id = result.stdout.strip()
    if not IMAGE_ID.fullmatch(image_id):
        raise SandboxUnavailable(
            f"Could not resolve an immutable local image ID for {image!r}."
        )
    return image_id


def json_outputs_equal(actual: Any, expected: Any) -> bool:
    """Compare JSON values strictly (Python otherwise equates true with 1)."""
    try:
        return json.dumps(
            actual, sort_keys=True, separators=(",", ":"), allow_nan=False
        ) == json.dumps(
            expected, sort_keys=True, separators=(",", ":"), allow_nan=False
        )
    except (TypeError, ValueError):
        return False


def validate_attempt_directory(attempt_directory: Path) -> Path:
    """Require candidate files to live outside the website checkout."""
    repository_root = Path(__file__).resolve().parents[2]
    try:
        resolved_directory = attempt_directory.resolve(strict=True)
    except OSError as error:
        raise ValueError("Attempt directory must already exist.") from error
    if not resolved_directory.is_dir():
        raise ValueError("Attempt directory must be a directory.")
    try:
        resolved_directory.relative_to(repository_root)
    except ValueError:
        return resolved_directory
    raise ValueError("Attempt directory must be outside the FreeAI.today repository.")


def run_case(
    source_path: Path,
    test_input: dict[str, Any],
    sandbox_path: Path,
    image: str,
    docker_binary: str = "docker",
) -> dict[str, Any]:
    command = build_docker_command(source_path, sandbox_path, image, docker_binary)
    try:
        result = subprocess.run(
            command,
            input=json.dumps(test_input, allow_nan=False),
            capture_output=True,
            text=True,
            timeout=SANDBOX_PROCESS_TIMEOUT_SECONDS,
            check=False,
            env=sandbox_subprocess_environment(),
        )
    except subprocess.TimeoutExpired:
        # This timeout can include Docker startup, so it is not a candidate score.
        return {"status": "sandbox_unavailable"}
    except OSError:
        return {"status": "sandbox_unavailable"}

    if result.returncode in (125, 126, 127):
        return {"status": "sandbox_unavailable"}
    if result.returncode != 0:
        return {"status": "code_error"}
    try:
        response = json.loads(result.stdout)
    except (json.JSONDecodeError, TypeError):
        return {"status": "malformed_output"}
    if not isinstance(response, dict) or response.get("ok") is not True:
        if isinstance(response, dict) and response.get("error") == "TimeoutError":
            return {"status": "timeout"}
        return {"status": "code_error"}
    return {"status": "complete", "output": response.get("output")}


def _run_test_group(
    source_path: Path,
    cases: tuple[Any, ...],
    sandbox_path: Path,
    image: str,
    docker_binary: str,
) -> tuple[int, int, int, bool]:
    passed = 0
    failures = 0
    infrastructure_failure = False
    for case in cases:
        execution = run_case(
            source_path,
            case.input,
            sandbox_path,
            image=image,
            docker_binary=docker_binary,
        )
        if execution["status"] == "sandbox_unavailable":
            infrastructure_failure = True
            break
        if execution["status"] != "complete":
            failures += 1
        elif json_outputs_equal(execution["output"], case.expected):
            passed += 1
    completed = 0 if infrastructure_failure else len(cases)
    return passed, completed, failures, infrastructure_failure


def evaluate_task(
    task: Task,
    source_path: Path,
    sandbox_path: Path,
    image: str,
    docker_binary: str = "docker",
) -> dict[str, Any]:
    public_passed, public_total, public_failures, public_unavailable = _run_test_group(
        source_path, task.public_cases, sandbox_path, image, docker_binary
    )
    if public_unavailable:
        return {
            "public_passed": 0,
            "public_total": 0,
            "hidden_passed": 0,
            "hidden_total": 0,
            "sandbox_status": "unavailable",
            "execution_failures": public_failures,
        }

    hidden_passed, hidden_total, hidden_failures, hidden_unavailable = _run_test_group(
        source_path, task.hidden_cases, sandbox_path, image, docker_binary
    )
    if hidden_unavailable:
        return {
            "public_passed": public_passed,
            "public_total": public_total,
            "hidden_passed": 0,
            "hidden_total": 0,
            "sandbox_status": "unavailable",
            "execution_failures": public_failures + hidden_failures,
        }
    return {
        "public_passed": public_passed,
        "public_total": public_total,
        "hidden_passed": hidden_passed,
        "hidden_total": hidden_total,
        "sandbox_status": "complete",
        "execution_failures": public_failures + hidden_failures,
    }


def evaluate_attempt(
    attempt_directory: Path,
    route: dict[str, Any],
    attempt_number: int,
    image: str,
    docker_binary: str = "docker",
) -> dict[str, Any]:
    if (
        not isinstance(attempt_number, int)
        or isinstance(attempt_number, bool)
        or not 1 <= attempt_number <= ATTEMPTS_PER_ROUTE
    ):
        raise ValueError("Attempt number must be 1, 2, or 3.")
    if not isinstance(route, dict) or any(
        not isinstance(route.get(field), str) or not route[field]
        for field in ("route_id", "provider_id", "provider_model_id")
    ):
        raise ValueError("Route must include exact route, provider, and model IDs.")
    attempt_directory = validate_attempt_directory(attempt_directory)
    sandbox_image_id = ensure_image_available(image, docker_binary)
    sandbox_path = Path(__file__).with_name("sandbox.py")
    task_results: dict[str, dict[str, Any]] = {}

    for task in TASKS:
        source_path = attempt_directory / f"{task.id}.py"
        if source_path.is_symlink():
            raise ValueError(f"Solution file must not be a symlink: {task.id}")
        if not source_path.is_file():
            continue
        task_results[task.id] = evaluate_task(
            task,
            source_path,
            sandbox_path,
            image=image,
            docker_binary=docker_binary,
        )

    return {
        "suite_id": SUITE_ID,
        "suite_version": SUITE_VERSION,
        "python_version": PYTHON_VERSION,
        "sandbox_image": image,
        "sandbox_image_id": sandbox_image_id,
        "route": {
            "route_id": route["route_id"],
            "provider_id": route["provider_id"],
            "provider_model_id": route["provider_model_id"],
        },
        "attempt": attempt_number,
        "access_status": "not_run",
        "task_results": task_results,
    }


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run offline test artifacts in an isolated, no-network Docker container."
    )
    parser.add_argument("--routes", type=Path, required=True, help="routes.json manifest")
    parser.add_argument("--route-id", required=True, help="exact route_id in the manifest")
    parser.add_argument("--attempt-directory", type=Path, required=True)
    parser.add_argument(
        "--attempt",
        type=int,
        choices=range(1, ATTEMPTS_PER_ROUTE + 1),
        required=True,
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--image",
        required=True,
        help="preloaded Python 3.12 image pinned by sha256 digest",
    )
    parser.add_argument("--docker", default="docker")
    args = parser.parse_args()

    manifest = _load_json(args.routes)
    route = next(
        (entry for entry in manifest["routes"] if entry["route_id"] == args.route_id),
        None,
    )
    if route is None:
        parser.error(f"unknown exact route_id: {args.route_id}")

    try:
        result = evaluate_attempt(
            args.attempt_directory,
            route,
            args.attempt,
            image=args.image,
            docker_binary=args.docker,
        )
    except SandboxUnavailable as error:
        print(f"Sandbox unavailable; no coding score produced: {error}", file=sys.stderr)
        return 2
    except ValueError as error:
        print(f"Invalid attempt directory or solution file: {error}", file=sys.stderr)
        return 2

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(result, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
