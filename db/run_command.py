#!/usr/bin/env python3
"""Run an existing test command and record only its status, exit code and duration."""
import argparse
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from db.client import Recorder


class TestCommandFailed(RuntimeError):
    def __init__(self, exit_code):
        super().__init__("external test command returned a nonzero exit code")
        self.exit_code = exit_code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--flow", required=True, help="Short test flow name")
    parser.add_argument("--device-id")
    parser.add_argument("--environment-id")
    parser.add_argument("--app")
    parser.add_argument("--app-version")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="Command after --")
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("provide a command after --")

    run = Recorder(args.flow, device_id=args.device_id,
                   environment_id=args.environment_id, app_name=args.app,
                   app_version=args.app_version)
    print(f"test_run_id={run.run_id}", file=sys.stderr)
    with run:
        exit_code = 0
        try:
            with run.step("Execute external test command"):
                # Stream output to the caller; never persist raw output or command args.
                result = subprocess.run(command, check=False)
                exit_code = result.returncode
                if exit_code:
                    raise TestCommandFailed(exit_code)
        except TestCommandFailed as exc:
            run.finish("failed", result_code=f"process_exit_{exc.exit_code}",
                       summary="External test command exited unsuccessfully; output was not stored.")
            return exc.exit_code
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
