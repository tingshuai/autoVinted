"""Common action errors used by independent workflow entry points."""
from __future__ import annotations

from ..wda import WDAError


class AccountBannedCompletion(WDAError):
    """A verified and saved ban is a completed flow, not a phone-gate success."""
    def __init__(self, saved_result: dict, proof: dict):
        if saved_result.get('saved') is not True or saved_result.get('shop_status') not in {'已封禁','已申诉'}:
            raise WDAError('The explicit account ban was not saved; flow completion is unproven')
        super().__init__('Verified account ban saved; registration flow completed without a phone gate')
        self.account_status = saved_result['shop_status']
        self.proof = proof


class HumanRequired(WDAError):
    def __init__(self, message: str, *, page: str, options: list[str] | None = None):
        super().__init__(message)
        self.page = page
        self.options = options or []
