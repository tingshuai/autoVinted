"""Command-line interface for the Vinted action optimization cycle."""

from __future__ import annotations

import argparse
import getpass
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

    action = subparsers.add_parser("action", help="Run one independent action script")
    action.add_argument("action_id", choices=sorted(ACTION_REGISTRY))
    action.add_argument("--wda-url", default=os.environ.get("VINTED_WDA_URL"), required=False)
    action.add_argument("--udid", default=os.environ.get("VINTED_XCODE_UDID"))
    action.add_argument("--device-id", default=os.environ.get("VINTED_COREDEVICE_ID"))
    action.add_argument("--account-index", type=int, default=1)
    action.add_argument("--use-existing-google-account", action="store_true",
                        help="Use a uniquely available signed-in Google account without entering credentials")
    action.add_argument("--browser-mode", choices=("apple-script", "cua"), default="apple-script",
                        help="Use local Chrome Apple Events or wait for a verified Computer Use refresh")
    return parser


def main(argv=None):
    args = _parser().parse_args(argv)
    if args.command == "loop":
        cycle_id, summary, selected, report, action_result = run_cycle(
            action=args.action, wda_url=args.wda_url, udid=args.udid,
            device_id=args.device_id,
        )
        print(json.dumps({"cycle_id": cycle_id, "selected_action": selected,
                          "action_result": action_result,
                          "report": str(report), "summary": summary}, ensure_ascii=False, indent=2))
        return 3 if action_result and action_result.get('status') in {'failed', 'blocked'} else 0
    store_password = None
    if args.action_id == "vinted.google_register":
        if args.use_existing_google_account:
            _parser().error("--use-existing-google-account is a login-only option")
        store_password = getpass.getpass("Vinted store password (8 ASCII letters/digits): ")
        if len(store_password) != 8 or not store_password.isascii() or not store_password.isalnum():
            _parser().error("Vinted store password must be exactly 8 ASCII letters/digits")
    result = execute_action(args.action_id, wda_url=args.wda_url, udid=args.udid,
                            device_id=args.device_id,
                            account_index=args.account_index,
                            use_existing_google_account=args.use_existing_google_account,
                            browser_mode=args.browser_mode,
                            store_password=store_password)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("status") == "passed" else 3


if __name__ == "__main__":
    raise SystemExit(main())
