from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from runner import (
    SandboxUnavailable,
    build_docker_command,
    ensure_image_available,
    json_outputs_equal,
    run_case,
    sandbox_subprocess_environment,
    validate_attempt_directory,
)

PINNED_TEST_IMAGE = "python:3.12-slim@sha256:" + ("a" * 64)
TEST_IMAGE_ID = "sha256:" + ("b" * 64)


class RunnerIsolationTests(unittest.TestCase):
    def test_docker_command_fails_closed_and_does_not_mount_site_or_credentials(self) -> None:
        command = build_docker_command(
            Path("candidate.py"),
            Path("sandbox.py"),
            image=PINNED_TEST_IMAGE,
        )
        joined = " ".join(command)
        self.assertIn("--pull=never", command)
        self.assertIn("--interactive", command)
        self.assertIn("--network=none", command)
        self.assertIn("--read-only", command)
        self.assertIn("--cap-drop=ALL", command)
        self.assertIn("--security-opt=no-new-privileges", command)
        self.assertIn("--memory=256m", command)
        self.assertIn("--pids-limit=32", command)
        self.assertNotIn("--env-file", joined)
        self.assertNotIn("GROQ_API_KEY", joined)
        self.assertNotIn("OPENROUTER_API_KEY", joined)
        self.assertNotIn("docker.sock", joined)
        self.assertNotIn("freeai.today/src", joined)
        self.assertEqual(command.count("--mount"), 2)
        self.assertTrue(
            all(
                "readonly" in command[index + 1]
                for index, value in enumerate(command)
                if value == "--mount"
            )
        )
        self.assertIn(PINNED_TEST_IMAGE, command)

    def test_image_must_be_digest_pinned_and_uses_immutable_local_id(self) -> None:
        with self.assertRaises(SandboxUnavailable):
            ensure_image_available("python:3.12-slim")

        with patch.dict(
            "os.environ",
            {"PATH": "trusted-path", "GROQ_API_KEY": "do-not-leak"},
            clear=True,
        ):
            with patch(
                "runner.subprocess.run",
                return_value=SimpleNamespace(returncode=0, stdout=TEST_IMAGE_ID),
            ) as run:
                self.assertEqual(
                    ensure_image_available(PINNED_TEST_IMAGE),
                    TEST_IMAGE_ID,
                )
        self.assertEqual(
            run.call_args.args[0],
            [
                "docker",
                "image",
                "inspect",
                "--format",
                "{{.Id}}",
                PINNED_TEST_IMAGE,
            ],
        )
        self.assertEqual(run.call_args.kwargs["env"], {"PATH": "trusted-path"})

    def test_docker_grader_process_does_not_inherit_api_keys(self) -> None:
        with patch.dict(
            "os.environ",
            {
                "PATH": "trusted-path",
                "GROQ_API_KEY": "do-not-leak",
                "OPENAI_API_KEY": "also-secret",
                "GITHUB_TOKEN": "not-for-the-grader",
                "APP_MODE": "test",
            },
            clear=True,
        ):
            self.assertEqual(
                sandbox_subprocess_environment(),
                {"PATH": "trusted-path", "APP_MODE": "test"},
            )
            with patch(
                "runner.subprocess.run",
                return_value=SimpleNamespace(returncode=1, stdout="", stderr=""),
            ) as run:
                run_case(
                    Path("candidate.py"),
                    {"value": 1},
                    Path("sandbox.py"),
                    PINNED_TEST_IMAGE,
                )
        self.assertEqual(
            run.call_args.kwargs["env"],
            {"PATH": "trusted-path", "APP_MODE": "test"},
        )

    def test_json_output_comparison_does_not_equate_booleans_and_numbers(self) -> None:
        self.assertFalse(json_outputs_equal(True, 1))
        self.assertTrue(
            json_outputs_equal(
                {"a": 1, "b": [True]},
                {"b": [True], "a": 1},
            )
        )

    def test_attempt_directory_must_be_outside_website_checkout(self) -> None:
        with self.assertRaisesRegex(
            ValueError,
            "outside the FreeAI.today repository",
        ):
            validate_attempt_directory(Path(__file__).resolve().parents[2])

        with TemporaryDirectory() as directory:
            self.assertEqual(
                validate_attempt_directory(Path(directory)),
                Path(directory).resolve(),
            )


if __name__ == "__main__":
    unittest.main()
