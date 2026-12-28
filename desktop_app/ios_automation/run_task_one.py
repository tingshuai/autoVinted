"""Run the verified iOS reinstall action for the selected phone."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vinted_automation.runner import execute_action


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    udid = sys.argv[1]
    try:
        result = execute_action(
            "vinted.reinstall",
            udid=udid,
            desktop_device=True,
            on_recorded=lambda run_id: emit({"type": "started", "runId": run_id}),
        )
        emit({"type": "result", "status": result["status"], "runId": result.get("run_id")})
    except Exception as error:
        emit({"type": "error", "detail": str(error)[:400]})
        sys.exit(1)
