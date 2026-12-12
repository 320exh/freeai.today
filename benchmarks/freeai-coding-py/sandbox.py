"""Tiny JSON input/output shim; invoked only inside the constrained container."""

from __future__ import annotations

import importlib.util
import json
import signal
import sys
from pathlib import Path


def _timeout(_signum: int, _frame: object) -> None:
    raise TimeoutError("candidate exceeded the per-case time limit")


def main() -> int:
    if len(sys.argv) != 2:
        print(json.dumps({"ok": False, "error": "invalid runner invocation"}))
        return 0

    source = Path(sys.argv[1])
    try:
        signal.signal(signal.SIGALRM, _timeout)
        signal.setitimer(signal.ITIMER_REAL, 3)
        spec = importlib.util.spec_from_file_location("candidate_solution", source)
        if spec is None or spec.loader is None:
            raise RuntimeError("could not load the solution file")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        solve = getattr(module, "solve", None)
        if not callable(solve):
            raise TypeError("solution must define solve(data)")

        data = json.load(sys.stdin)
        output = solve(data)
        encoded = json.dumps(output, allow_nan=False, separators=(",", ":"))
        print(json.dumps({"ok": True, "output": json.loads(encoded)}, allow_nan=False))
    except TimeoutError:
        print(json.dumps({"ok": False, "error": "TimeoutError"}))
    except BaseException as error:
        # Do not print tracebacks, environment data, or hidden test data.
        print(json.dumps({"ok": False, "error": type(error).__name__}))
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
