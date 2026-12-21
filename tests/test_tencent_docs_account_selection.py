from pathlib import Path
import hashlib
import os
import tempfile
import unittest
from xml.etree import ElementTree
from zipfile import ZipFile
from unittest.mock import patch

from vinted_automation.actions.tencent_docs import (
    _is_eligible_registration_row,
    _read_xlsx_sheet,
    _read_registration_account_from_xlsx,
    increment_trailing_number,
    update_store_record,
)
from vinted_automation.workflow_config import WorkflowResources


def _write_xlsx_fixture(path: Path, *, wrong_headers=False):
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    office_rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package_rel = "http://schemas.openxmlformats.org/package/2006/relationships"
    ElementTree.register_namespace("", main)
    ElementTree.register_namespace("r", office_rel)
    values = [
        "店铺名", "店铺密码", "店铺邮箱", "店铺邮箱密码", "辅助邮箱", "2FA",
        "old-shop", "old-password", "used@example.test", "used-mail-password",
        "free@example.test", "free-mail-password", "recovery@example.test",
        "otpauth://totp/fixture?secret=TESTONLY", "second@example.test", "second-password",
        "AD/手机编号", "unit-009",
    ]
    shared = ElementTree.Element(f"{{{main}}}sst", count=str(len(values)), uniqueCount=str(len(values)))
    for value in values:
        item = ElementTree.SubElement(shared, f"{{{main}}}si")
        ElementTree.SubElement(item, f"{{{main}}}t").text = value
    book = ElementTree.Element(f"{{{main}}}workbook")
    sheets = ElementTree.SubElement(book, f"{{{main}}}sheets")
    ElementTree.SubElement(sheets, f"{{{main}}}sheet", name="工作表1", sheetId="1",
                           attrib={f"{{{office_rel}}}id": "rId1"})
    rels = ElementTree.Element(f"{{{package_rel}}}Relationships")
    ElementTree.SubElement(rels, f"{{{package_rel}}}Relationship", Id="rId1",
                           Type="worksheet", Target="worksheets/sheet1.xml")
    worksheet = ElementTree.Element(f"{{{main}}}worksheet")
    data = ElementTree.SubElement(worksheet, f"{{{main}}}sheetData")

    def add_row(row_number, items):
        row = ElementTree.SubElement(data, f"{{{main}}}row", r=str(row_number))
        for column, index in items.items():
            cell = ElementTree.SubElement(row, f"{{{main}}}c", r=f"{column}{row_number}", t="s")
            ElementTree.SubElement(cell, f"{{{main}}}v").text = str(index)

    add_row(2, {"C": 16, "E": 0, "G": 1, "I": 2 if not wrong_headers else 0,
                "J": 3, "K": 4, "L": 5})
    add_row(3, {"C": 17, "E": 6, "G": 7, "I": 8, "J": 9})
    add_row(4, {"I": 10, "J": 11, "K": 12, "L": 13})
    add_row(5, {"I": 14, "J": 15})
    with ZipFile(path, "w") as archive:
        archive.writestr("xl/workbook.xml", ElementTree.tostring(book, encoding="utf-8", xml_declaration=True))
        archive.writestr("xl/_rels/workbook.xml.rels", ElementTree.tostring(rels, encoding="utf-8", xml_declaration=True))
        archive.writestr("xl/sharedStrings.xml", ElementTree.tostring(shared, encoding="utf-8", xml_declaration=True))
        archive.writestr("xl/worksheets/sheet1.xml", ElementTree.tostring(worksheet, encoding="utf-8", xml_declaration=True))


class RegistrationAccountEligibilityTests(unittest.TestCase):
    def test_skips_row_with_existing_store_name_and_password(self):
        self.assertFalse(_is_eligible_registration_row(
            store_name="existing-shop", store_password="secret",
            email="mailbox@example.test", password="mailbox-password",
        ))

    def test_accepts_unused_row_with_mailbox_credentials(self):
        self.assertTrue(_is_eligible_registration_row(
            store_name="", store_password="", email="mailbox@example.test",
            password="mailbox-password",
        ))

    def test_requires_both_store_fields_to_be_blank(self):
        for store_name, store_password in (("existing-shop", ""), ("", "existing")):
            with self.subTest(store_name=bool(store_name), store_password=bool(store_password)):
                self.assertFalse(_is_eligible_registration_row(
                    store_name=store_name, store_password=store_password,
                    email="mailbox@example.test", password="mailbox-password",
                ))

    def test_requires_both_mailbox_fields(self):
        self.assertFalse(_is_eligible_registration_row(
            store_name="", store_password="", email="mailbox@example.test", password="",
        ))
        self.assertFalse(_is_eligible_registration_row(
            store_name="", store_password="", email="", password="mailbox-password",
        ))

    def test_ignores_whitespace_in_empty_cells(self):
        self.assertTrue(_is_eligible_registration_row(
            store_name="  ", store_password="\t", email="mailbox@example.test",
            password="mailbox-password",
        ))

    def test_increments_trailing_number_and_preserves_width(self):
        self.assertEqual(increment_trailing_number("yf-82-146"), "yf-82-147")
        self.assertEqual(increment_trailing_number("unit-009"), "unit-010")
        with self.assertRaises(ValueError):
            increment_trailing_number("no-number")


class LocalXlsxAccountSelectionTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = Path(self.temp_dir.name) / "fixture.xlsx"
        _write_xlsx_fixture(self.path)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_selects_first_unused_row_and_keeps_optional_material_in_memory(self):
        account = _read_registration_account_from_xlsx(self.path, 1, WorkflowResources())
        self.assertEqual(account["row"], 4)
        self.assertTrue(account["email"].endswith("@example.test"))
        self.assertTrue(account["password"])
        self.assertTrue(account["recovery_email"])
        self.assertTrue(account["totp_secret"].startswith("otpauth://"))

    def test_account_index_selects_nth_eligible_row(self):
        account = _read_registration_account_from_xlsx(self.path, 2, WorkflowResources())
        self.assertEqual(account["row"], 5)

    def test_rejects_unexpected_headers(self):
        _write_xlsx_fixture(self.path, wrong_headers=True)
        with self.assertRaisesRegex(RuntimeError, "headers differ"):
            _read_registration_account_from_xlsx(self.path, 1, WorkflowResources())

    def test_default_task3_path_and_environment_override(self):
        with patch.dict(os.environ, {}, clear=True):
            expected_root = (r"D:\CodexData\CodexDownloads" if os.name == "nt"
                             else "CodexDownloads")
            self.assertTrue(WorkflowResources().tencent_local_workbook_path.endswith(
                os.path.join(expected_root, "YT-UK-隐身器-task3-local.xlsx")))
        with patch.dict(os.environ, {"VINTED_TENCENT_XLSX_PATH": str(self.path)}):
            self.assertEqual(WorkflowResources().tencent_local_workbook_path, str(self.path))

    def test_store_fields_write_to_local_xlsx_and_are_read_back(self):
        with patch.dict(os.environ, {"VINTED_TENCENT_XLSX_PATH": str(self.path)}):
            result = update_store_record(
                document_name="local copy", account_index=1,
                store_name="new-shop", store_password="NewPass!8",
            )
        cells = _read_xlsx_sheet(self.path, "工作表1")
        self.assertEqual(result["row"], 4)
        self.assertTrue(result["verified"])
        self.assertEqual(cells[4]["E"], "new-shop")
        self.assertEqual(cells[4]["G"], "NewPass!8")
        self.assertEqual(cells[3]["E"], "old-shop")
        self.assertEqual(cells[3]["G"], "old-password")
        if os.name != "nt":
            self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

    def test_task4_number_write_checks_header_and_previous_value(self):
        with patch.dict(os.environ, {"VINTED_TENCENT_XLSX_PATH": str(self.path)}):
            result = update_store_record(
                document_name="local copy", account_index=1, account_row=4,
                device_number="unit-010", expected_device_number="",
            )
        cells = _read_xlsx_sheet(self.path, "工作表1")
        self.assertTrue(result["verified"])
        self.assertEqual(result["device_number_cell"], "C4")
        self.assertEqual(cells[4]["C"], "unit-010")

    def test_conflict_refuses_local_write_without_changing_file(self):
        with ZipFile(self.path, "r") as source:
            parts = {item.filename: source.read(item.filename) for item in source.infolist()}
        ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        worksheet = ElementTree.fromstring(parts["xl/worksheets/sheet1.xml"])
        row = next(node for node in worksheet.findall(f".//{{{ns}}}row") if node.get("r") == "4")
        cell = ElementTree.SubElement(row, f"{{{ns}}}c", r="E4", t="s")
        ElementTree.SubElement(cell, f"{{{ns}}}v").text = "6"
        parts["xl/worksheets/sheet1.xml"] = ElementTree.tostring(
            worksheet, encoding="utf-8", xml_declaration=True
        )
        with ZipFile(self.path, "w") as output:
            for name, payload in parts.items():
                output.writestr(name, payload)
        before = hashlib.sha256(self.path.read_bytes()).digest()
        with patch.dict(os.environ, {"VINTED_TENCENT_XLSX_PATH": str(self.path)}):
            with self.assertRaisesRegex(RuntimeError, "conflicting values"):
                update_store_record(
                    document_name="local copy", account_index=1,
                    store_name="new-shop", store_password="NewPass!8", account_row=4,
                )
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).digest(), before)


if __name__ == "__main__":
    unittest.main()
