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
    loop.add_argument("--allow-uninstall", action="store_true",
                      help="Authorize the Vinted uninstall/reinstall action for this invocation")
    loop.add_argument("--account-index", type=int, default=1)

    action = subparsers.add_parser("action", help="Run one independent action script")
    action.add_argument("action_id", choices=sorted(ACTION_REGISTRY))
    action.add_argument("--wda-url", default=os.environ.get("VINTED_WDA_URL"), required=False)
    action.add_argument("--udid", default=os.environ.get("VINTED_XCODE_UDID"))
    action.add_argument("--device-id", default=os.environ.get("VINTED_COREDEVICE_ID"))
    action.add_argument("--allow-uninstall", action="store_true")
    action.add_argument("--account-index", type=int, default=1)
    return parser


def main(argv=None):
    args = _parser().parse_args(argv)
    if args.command == "loop":
        cycle_id, summary, selected, report, action_result = run_cycle(
            action=args.action, wda_url=args.wda_url, udid=args.udid,
            device_id=args.device_id, allow_destructive=args.allow_uninstall,
        )
        print(json.dumps({"cycle_id": cycle_id, "selected_action": selected,
                          "action_result": action_result,
                          "report": str(report), "summary": summary}, ensure_ascii=False, indent=2))
        return 0
    result = execute_action(args.action_id, wda_url=args.wda_url, udid=args.udid,
                            device_id=args.device_id, allow_destructive=args.allow_uninstall,
                            account_index=args.account_index)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("status") == "passed" else 3


if __name__ == "__main__":
    raise SystemExit(main())
