"""Non-secret resource locators and configurable local document path.

Secrets such as the IP refresh license query and all account credentials are
intentionally excluded. Task 3 targets the configured local workbook; the
Tencent Docs title override remains for legacy UI actions in other flows.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import os
import re


@dataclass(frozen=True)
class WorkflowResources:
    tencent_doc_name: str = field(
        default_factory=lambda: os.environ.get(
            "VINTED_TENCENT_DOC_NAME", "YT-UK-隐身器"
        )
    )
    tencent_local_workbook_path: str = field(
        default_factory=lambda: os.environ.get("VINTED_TENCENT_XLSX_PATH") or os.path.join(
            os.path.expanduser("~"), "CodexData", "CodexDownloads",
            "YT-UK-隐身器-task3-local.xlsx",
        )
    )
    tencent_sheet_name: str = "工作表1"

    tencent_docs_bundle_id: str = "com.tencent.mac.tdappdesktop"
    tencent_google_account_order_source: str = "腾讯文档账号行顺序"
    tencent_store_name_field: str = "店铺名"
    tencent_store_password_field: str = "店铺密码"
    tencent_google_email_field: str = "店铺邮箱"
    tencent_google_password_field: str = "店铺邮箱密码"
    tencent_recovery_email_field: str = "辅助邮箱"
    tencent_totp_field: str = "2FA"
    tencent_store_name_column: str = "E"
    tencent_store_password_column: str = "G"
    tencent_first_data_row: int = 3
    tencent_google_email_column: str = "I"
    tencent_google_password_column: str = "J"
    tencent_recovery_email_column: str = "K"
    tencent_totp_column: str = "L"
    # User confirmed the correct header at C2 is AD/手机号; the screenshot's
    # apparent AP/手机号 was a typo. This value is also used to rename AMG's
    # selected current backup after incrementing its trailing number.
    tencent_device_number_field: str = "AD/手机号"
    tencent_device_number_header_cell: str = "C2"
    tencent_device_number_column: str = "C"
    shadowrocket_bundle_id: str = "com.liguangming.Shadowrocket"
    amg_bundle_id: str = "com.superdev.AMG"
    amg_one_click_new_device_label: str = "一键新机"
    amg_backup_records_label: str = "备份记录"
    vinted_bundle_id: str = "lt.manodrabuziai.fr"
    app_store_bundle_id: str = "com.apple.AppStore"

    ip_refresh_host: str = "rotate.changeip.cloud"
    ip_refresh_path: str = "/backend/api_v1/proxy/change-ip"

    shadowrocket_switch_reference_frame: tuple[int, int, int, int] = (
        323,
        118,
        51,
        32,
    )
    amg_backup_records_reference_frame: tuple[int, int, int, int] = (
        16,
        226,
        119,
        21,
    )
    amg_one_tap_new_device_reference_frame: tuple[int, int, int, int] = (
        16,
        306,
        116,
        21,
    )
    reference_screen_points: tuple[int, int] = (414, 896)

    @staticmethod
    def normalize_document_title(title: str) -> str:
        """Ignore incidental spacing differences in the displayed title."""
        return re.sub(r"\s+", "", title).casefold()

    def matches_document_title(self, title: str) -> bool:
        return self.normalize_document_title(title) == self.normalize_document_title(
            self.tencent_doc_name
        )


__all__ = ["WorkflowResources"]
