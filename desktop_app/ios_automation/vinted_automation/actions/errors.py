"""Common action errors used by independent workflow entry points."""
from __future__ import annotations

from ..wda import WDAError


class HumanRequired(WDAError):
    def __init__(self, message: str, *, page: str, options: list[str] | None = None):
        super().__init__(message)
        self.page = page
        self.options = options or []
