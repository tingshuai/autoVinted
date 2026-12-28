"""Stable name and independent task IDs for the tested iPhone workflow.

The three actions remain separately scheduled. This manifest lets a shared
desktop shell identify their Recorder runs without importing the iOS UI or
its private business database.
"""

IOS_FLOW_NAME = "iOS流程"
IOS_FLOW_ACTIONS = frozenset({
    "vinted.reinstall",
    "environment.refresh",
    "vinted.google_register",
})
