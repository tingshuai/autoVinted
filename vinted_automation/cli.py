"""Command-line interface for the Vinted action optimization cycle."""

from __future__ import annotations

import argparse
import json
import os
import sys

from .optimizer import ACTION_REGISTRY, run_cycle
from .runner import execute_action


def _parser():
    parser = argparse.ArgumentParser(prog="vinted-automation")
    subparsers = parser.add_subparsers(dest="command", required=True)
    loop = subparsers.add_parser("loop", help="Analyze evidence, select a route, and run one eligible probe")
    loop.add_argument("--once", action="store_true", help="Run exactly one optimization cycle (default)")
    loop.add_argument("--action", choices=sorted(ACTION_REGISTRY), help="Override the selected probe action")
    loop.add_argument("--wda-url", default=os.environ.get("VINTED_WDA_URL"))
    loop.add_argument("--udid", default=os.environ.get("VINTED_XCODE_UDID"))
    loop.add_argument("--device-id", default=os.environ.get("VINTED_COREDEVICE_ID"))
    loop.add_argument("--account-index", type=int, default=1)
    loop.add_argument("--account-row", type=int,
                      help="Explicit local workbook row required when probing Task 4")

    action = subparsers.add_parser("action", help="Run one independent action script")
    action.add_argument("action_id", choices=sorted(ACTION_REGISTRY))
    action.add_argument("--wda-url", default=os.environ.get("VINTED_WDA_URL"), required=False)
    action.add_argument("--udid", default=os.environ.get("VINTED_XCODE_UDID"))
    action.add_argument("--device-id", default=os.environ.get("VINTED_COREDEVICE_ID"))
    action.add_argument("--account-index", type=int, default=1)
    action.add_argument("--account-row", type=int,
                        help="Explicit local workbook row for Task 4, or Task 3 resume")
    action.add_argument("--google-account-source", choices=("temporary-file", "preliminary-keychain", "local-workbook"),
                        default=None,
                        help="Defaults to the configured local XLSX for registration, or the 24-hour test file for login")
    action.add_argument("--resume-registration", action="store_true",
                        help="Resume registration at the current Google/Vinted checkpoint; re-enter the selected workbook account only if Google returned to its credential form")
    action.add_argument("--mailbox-code", default=os.environ.get("VINTED_MAILBOX_CODE"),
                        help="Mailbox verification code for Task 3.1 email verification resume")
    action.add_argument("--use-existing-google-account", action="store_true",
                        help="Use a uniquely available signed-in Google account without entering credentials")
    action.add_argument("--browser-mode", choices=("apple-script", "cua"),
                        default=("cua" if os.name == "nt" else "apple-script"),
                        help="Use local Chrome Apple Events or wait for a verified Computer Use refresh")
    return parser


def main(argv=None):
    args = _parser().parse_args(argv)
    if args.command == "loop":
        if args.action == "vinted.password_number" and args.account_row is None:
            _parser().error("looping vinted.password_number requires --account-row")
        cycle_id, summary, selected, report, action_result = run_cycle(
            action=args.action, wda_url=args.wda_url, udid=args.udid,
            device_id=args.device_id, account_row=args.account_row,
            account_index=args.account_index,
        )
        print(json.dumps({"cycle_id": cycle_id, "selected_action": selected,
                          "action_result": action_result,
                          "report": str(report), "summary": summary}, ensure_ascii=False, indent=2))
        return 3 if action_result and action_result.get('status') in {'failed', 'blocked'} else 0
    store_password = None
    if args.action_id == "vinted.google_register" and args.use_existing_google_account:
        _parser().error("--use-existing-google-account is a login-only option")
    if args.resume_registration and args.action_id not in {
            "vinted.google_register", "vinted.safari_register"}:
        _parser().error("--resume-registration is valid only for registration tasks")
    if args.resume_registration and args.account_row is None:
        _parser().error("resuming registration requires --account-row so the saved username is matched to the same account")
    if args.action_id == "vinted.password_number" and args.account_row is None:
        _parser().error("vinted.password_number requires --account-row")
    google_account_source = args.google_account_source or (
        "local-workbook" if args.action_id in {"vinted.google_register", "vinted.safari_register"}
        else "temporary-file")
    result = execute_action(args.action_id, wda_url=args.wda_url, udid=args.udid,
                            device_id=args.device_id,
                            account_index=args.account_index,
                            use_existing_google_account=args.use_existing_google_account,
                            browser_mode=args.browser_mode,
                            store_password=store_password,
                            google_account_source=google_account_source,
                            resume_registration=args.resume_registration,
                            account_row=args.account_row,
                            mailbox_code=args.mailbox_code)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("status") == "passed" else 3


if __name__ == "__main__":
    raise SystemExit(main())
