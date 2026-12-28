from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from uuid import uuid4

from vinted_automation.desktop_account import AccountBinding
from vinted_automation.desktop_bridge import _execute_phone_job, _inventory, _verify_refresh_link, dispatch
from vinted_automation.desktop_store import DesktopReviewRequired, DesktopStore
from vinted_automation.wda_bootstrap import desktop_device_key


class DesktopInventoryTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "Windows USB inventory requires Node")
    def test_unreadable_phone_does_not_hide_other_paired_phones(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory(
            prefix="desktop-ios-inventory-", dir=os.environ.get("AUTOVINTED_IOS_TEST_ROOT"))))
        modules = (home / "node_modules/appium-xcuitest-driver/node_modules/appium-ios-device/build/lib")
        modules.mkdir(parents=True)
        (modules / "utilities.js").write_text("""
exports.getConnectedDevices = async () => ['missing-version', 'usable-phone'];
exports.getDeviceInfo = async id => {
    if (id === 'missing-version') throw new Error('Lockdown did not respond');
    return { ProductVersion: '16.6', ProductType: 'iPhone10,4' };
};
""", encoding="utf-8")
        (modules / "services.js").write_text("""
exports.startInstallationProxyService = async () => ({
    listApplications: async () => ({ [process.argv[3]]: {} }),
    close() {},
});
""", encoding="utf-8")
        with patch.dict(os.environ, {"APPIUM_HOME": str(home)}), \
             patch("vinted_automation.desktop_bridge._windows_legacy_xctest_tool") as tool:
            tool.return_value.is_file.return_value = True
            unavailable, ready = _inventory()
        self.assertEqual(unavailable["id"], desktop_device_key("missing-version"))
        self.assertIsNone(unavailable["ios"])
        self.assertFalse(unavailable["ready"])
        self.assertEqual(ready["id"], desktop_device_key("usable-phone"))
        self.assertEqual(ready["ios"], "16.6")
        self.assertTrue(ready["ready"])

    def test_registered_tunnel_without_developer_service_is_not_queueable(self):
        phones = [{"udid": "phone1", "osVersion": "18.5"}, {"udid": "phone2", "osVersion": "18.5"}]
        first, second = MagicMock(), MagicMock()
        first.__enter__.return_value.read.return_value = '{"address":"fd00::1","services":{}}'
        second.__enter__.return_value.read.return_value = (
            '{"address":"fd00::2","services":{"com.apple.dt.testmanagerd.remote":{"port":123}}}'
        )
        with patch("vinted_automation.desktop_bridge._windows_device_inventory", return_value=phones), \
             patch("vinted_automation.desktop_bridge.urlopen", side_effect=[first, second]):
            not_ready, ready = _inventory()
        self.assertFalse(not_ready["ready"])
        self.assertIn("XCTest", not_ready["reason"])
        self.assertTrue(ready["ready"])

    def test_legacy_phone_uses_usb_only_after_the_signed_runner_is_found(self):
        phones = [{"udid": "phone1", "osVersion": "16.6", "legacyWdaInstalled": False},
                  {"udid": "phone2", "osVersion": "16.6", "legacyWdaInstalled": True}]
        with patch("vinted_automation.desktop_bridge._windows_device_inventory", return_value=phones) as inventory, \
             patch("vinted_automation.desktop_bridge._windows_legacy_xctest_tool") as tool, \
             patch("vinted_automation.desktop_bridge.urlopen") as remote:
            tool.return_value.is_file.return_value = True
            not_ready, ready = _inventory()
        self.assertFalse(not_ready["ready"])
        self.assertTrue(ready["ready"])
        inventory.assert_called_once_with(include_legacy_runner=True)
        remote.assert_not_called()


@unittest.skipUnless(os.name == "nt", "The desktop store uses Windows DPAPI")
class DesktopStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(tempfile.TemporaryDirectory(
            prefix="desktop-ios-store-", dir=os.environ.get("AUTOVINTED_IOS_TEST_ROOT")))
        self.path = Path(self.temp) / "business.sqlite3"
        self.store = DesktopStore(self.path)

    def archive(self, emails, country="GB"):
        raw = "\n".join(f"{email}----FixtureMailboxSecret9!----recovery@example.test" for email in emails)
        rows = [{"row": index, "fields": {"shop_email": email, "shop_email_password": "FixtureMailboxSecret9!",
                                         "recovery_email": "recovery@example.test"}}
                for index, email in enumerate(emails, 1)]
        return self.store.archive(country, "fixture.txt", raw.encode(), rows)

    def link(self, number):
        self.store.add_link("GB", f"Fixture link {number}", hashlib.sha256(str(number).encode()).hexdigest(), 300,
                            refresh_url=f"https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=fixture-{number}",
                            socks5=f"proxy{number}.example.test:1080")

    def seed_public_review(self, account_id, username, *times):
        with self.store.connection(write=True) as db:
            db.executemany("INSERT INTO public_reviews(account_id,username,due_at) VALUES (?,?,?)",
                           [(account_id, username, when) for when in times])

    def test_account_history_merges_scoped_results_and_paginates_equal_timestamps(self):
        account_id, other_id = self.archive(["owner@example.test", "other@example.test"])["ids"]
        review_run, review_job, blocked_job = (str(uuid4()) for _ in range(3))
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name='old_shop' WHERE id=?", (account_id,))
            db.execute("""INSERT INTO jobs(id,country,action,account_id,status,created_at,recorder_id,detail)
                          VALUES (?,'GB','vinted.account_review',?,'passed','2026-12-01T01:00:00Z',?,'verified')""",
                       (review_job, account_id, review_run))
            db.execute("""INSERT INTO mobile_reviews(account_id,run_id,checked_at,account_status,payment_method)
                          VALUES (?,?,'2026-12-01T01:00:01Z','已封禁','MangoPay')""", (account_id, review_run))
            db.execute("""INSERT INTO jobs(id,country,action,account_id,status,created_at,detail)
                          VALUES (?,'GB','vinted.appeal_receipt',?,'blocked','2026-12-01T01:00:02Z','测试回执未核实')""",
                       (blocked_job, account_id))
            db.execute("""INSERT INTO public_review_checks(account_id,username,source,checked_at,state,reason)
                          VALUES (?,'other_shop','manual','2026-12-01T01:00:04Z','unverified','different account')""",
                       (other_id,))
        with patch("vinted_automation.desktop_store._now", return_value="2026-12-01T01:00:03Z"):
            for number in range(25):
                self.store.save_review("GB", account_id, "old_shop", {"state": "unverified", "reason": f"check {number}"})
        first = self.store.account_history("GB", account_id)
        self.assertEqual(len(first["entries"]), 24)
        self.assertEqual([entry["summary"] for entry in first["entries"]], [f"check {n}" for n in range(24, 0, -1)])
        second = self.store.account_history("GB", account_id, first["next"])
        self.assertIsNone(second["next"])
        self.assertEqual([entry["kind"] for entry in second["entries"]], ["public", "task", "mobile"])
        self.assertEqual(second["entries"][0]["username"], "old_shop")
        self.assertEqual(second["entries"][1]["summary"], "测试回执未核实")
        self.assertEqual(second["entries"][2]["job_id"], review_job)
        self.assertEqual(second["entries"][2]["payment_method"], "MangoPay")
        self.assertTrue(second["entries"][2]["can_show_evidence"])
        self.assertNotIn("FixtureMailboxSecret9!", json.dumps(first))
        self.assertIsNone(self.store.account(account_id, "GB")["review_result"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.account_history("FR", account_id)
        with self.assertRaises(DesktopReviewRequired):
            self.store.account_history("GB", account_id, [999999999, "unknown", "abc"])

    def test_desktop_clipboard_exposes_options_and_a_single_confirmed_field(self):
        account_id, = self.archive(["owner@example.test"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.password_number")
        binding.update(binding.slot, store_name=None, store_password="SyntheticStorePassword!", expected_store_password="",
                       device_number="IOS-42", expected_device_number="")
        store = DesktopStore(self.path)
        options = dispatch(store, {"command": "account-copy-options", "country": "GB", "id": account_id})
        self.assertEqual(options["device_number"], "IOS-42")
        self.assertEqual(set(options["copy_fields"]), {"shop_email", "shop_email_password", "shop_password", "recovery_email"})
        self.assertNotIn("SyntheticStorePassword!", json.dumps(options))
        self.assertNotIn("FixtureMailboxSecret9!", json.dumps(options))
        request = {"command": "account-copy-value", "country": "GB", "id": account_id, "field": "shop_password"}
        self.assertEqual(dispatch(store, request), "SyntheticStorePassword!")
        for invalid in ({"country": "FR"}, {"field": "two_factor_auth"}, {"field": "credentials"}):
            with self.assertRaises(DesktopReviewRequired):
                dispatch(store, {**request, **invalid})
        with closing(sqlite3.connect(self.path)) as db:
            fields, secrets = db.execute("SELECT fields,credentials FROM accounts WHERE id=?", (account_id,)).fetchone()
            self.assertNotIn("SyntheticStorePassword!", fields)
            self.assertNotIn(b"SyntheticStorePassword!", secrets)

    def test_refresh_status_projection_is_scoped_and_excludes_local_link_details(self):
        device = "a" * 24
        selector = "b" * 64
        scope = "c" * 64
        self.store.add_link("GB", "private label", selector, 300)
        link_id = self.store.snapshot("GB")["links"][0]["id"]
        initial = self.store.refresh_status_projection(scope, 100)
        self.assertEqual(initial["revision"], 1)
        status, = initial["links"]
        self.assertEqual((status["country"], status["state"], status["remainingSeconds"]), ("GB", "available", 0))
        self.assertNotEqual(status["id"], selector)
        self.assertNotEqual(status["id"], link_id)
        self.assertEqual(set(status), {"id", "country", "state", "remainingSeconds"})
        job, = self.store.enqueue("GB", "environment.refresh", [], link_id=link_id)
        self.assertEqual(self.store.claim([device], 100)["id"], job)
        self.assertEqual(self.store.refresh_status_projection(scope, 100)["links"][0]["state"], "busy")
        self.store.record_refresh_state(job, "pending", 100, 0)
        pending = self.store.refresh_status_projection(scope, 100)["links"][0]
        self.assertEqual(pending["state"], "pending")
        self.assertEqual(pending["lastCheck"], {"status": "pending", "at": 100})
        self.store.record_refresh_state(job, "verified", 100, 35)
        self.store.finish(job, "passed", None)
        reopened = DesktopStore(self.store.path)
        cooling = reopened.refresh_status_projection(scope, 103)
        self.assertEqual(cooling["revision"], 4)
        self.assertEqual(cooling["links"][0]["remainingSeconds"], 297)
        self.assertEqual(cooling["links"][0]["state"], "cooldown")
        self.assertEqual(cooling["links"][0]["lastCheck"], {"status": "verified", "at": 100})
        expired = reopened.refresh_status_projection("d" * 64, 500)
        self.assertEqual(expired["revision"], 1)
        self.assertEqual(expired["links"][0]["state"], "available")
        self.assertEqual(expired["links"][0]["lastCheck"], self.store.snapshot("GB")["links"][0]["lastCheck"])

    def test_network_configuration_edits_preserve_cooldown_and_respect_task_ownership(self):
        one = "a" * 24
        self.link(1)
        link_id = self.store.snapshot("GB")["links"][0]["id"]
        pair = self.store.saved_network_pair("GB", link_id)
        self.assertEqual(pair["socks5"], "proxy1.example.test:1080")
        self.assertIsNone(self.store.snapshot("GB")["links"][0]["device"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.update_link("FR", link_id, "Renamed", 60)
        job, = self.store.enqueue("GB", "environment.refresh", [], link_id=link_id)
        with self.assertRaises(DesktopReviewRequired):
            self.store.update_link("GB", link_id, "Renamed", 60)
        self.assertEqual(self.store.claim([one], 100)["id"], job)
        self.store.record_refresh_state(job, "pending", 100, 0)
        self.store.finish(job, "blocked", "Fixture")
        with self.assertRaises(DesktopReviewRequired):
            self.store.remove_link("GB", link_id, 101)
        pending = self.store.refresh_link_for_review("GB", link_id)
        self.store.confirm_refresh_availability("GB", link_id, pending["result"], 101, 299)
        self.store.update_link("GB", link_id, " Renamed ", 60, socks5="proxy.example.test:1081")
        link, = self.store.snapshot("GB")["links"]
        self.assertEqual((link["label"], link["device"], link["cooldown_seconds"], link["ready_after"]),
                         ("Renamed", None, 60, 400))
        self.assertEqual(self.store.saved_network_pair("GB", link_id), {**pair, "socks5": "proxy.example.test:1081"})
        self.assertEqual(link["lastCheck"], {"status": "inspected", "at": 101})
        with self.assertRaises(DesktopReviewRequired):
            self.store.remove_link("GB", link_id, 399)
        self.store.remove_link("GB", link_id, 400)
        snapshot = self.store.snapshot("GB")
        self.assertEqual(snapshot["links"], [])
        self.assertEqual(snapshot["jobs"][0]["id"], job)
        self.assertIsNone(snapshot["jobs"][0]["link_id"])

    def test_xinlan_resumes_original_batch_and_keeps_receipts_scoped_to_authorization(self):
        archive = self.archive(["one@example.test", "two@example.test"])
        first, second = archive["ids"]
        batch_id = archive["importId"]
        scope, other_scope = "a" * 64, "b" * 64
        original = b"one@example.test----FixtureMailboxSecret9!----recovery@example.test\ntwo@example.test----FixtureMailboxSecret9!----recovery@example.test"
        renamed = self.store.archive("GB", "renamed.txt", original, [])
        self.assertEqual(renamed["importId"], batch_id)
        self.assertEqual(self.store.xinlan_accounts("GB", [first])[0]["filename"], "fixture.txt")

        self.store.record_xinlan_inventory("GB", scope, [first, second], [first])
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_xinlan_group("GB", scope, [first, second], "[iOS][GB] fixture.txt")
        self.store.record_xinlan_group("GB", scope, [first], "[iOS][GB] fixture.txt")
        self.store = DesktopStore(self.path)
        self.assertEqual(self.store.pending_xinlan_batch("GB", batch_id, scope), [second])
        self.assertEqual(self.store.pending_xinlan_batch("GB", batch_id, other_scope), [first, second])
        self.assertEqual(self.store.pending_xinlan_batch("FR", batch_id, scope), [])
        rows = {row["id"]: row for row in self.store.snapshot("GB", scope)["accounts"]}
        self.assertTrue(rows[first]["xinlan_inventory_confirmed"])
        self.assertEqual(rows[first]["xinlan_group"], "[iOS][GB] fixture.txt")
        self.assertFalse(rows[second]["xinlan_inventory_confirmed"])
        self.assertTrue(all(row["xinlan_group"] is None for row in self.store.snapshot("GB", other_scope)["accounts"]))
        self.store.set_enabled("GB", second, False)
        self.assertEqual(self.store.pending_xinlan_batch("GB", batch_id, scope), [])

    def test_import_consolidates_file_and_email_duplicates_with_country_isolation(self):
        first = self.archive(["first@example.test", "FIRST@example.test"])
        self.assertEqual((first["added"], first["skipped"]), (1, 1))
        self.assertEqual(self.archive(["first@example.test", "FIRST@example.test"])["importId"], first["importId"])
        account = self.store.account(first["ids"][0], "GB")
        self.assertEqual(account["fields"]["shop_email_password"], "FixtureMailboxSecret9!")
        self.assertNotIn(b"FixtureMailboxSecret9!", self.path.read_bytes())
        self.assertNotIn("shop_email_password", self.store.snapshot("GB")["accounts"][0])
        self.assertEqual(self.archive(["first@example.test"], "FR")["added"], 1)
        self.assertEqual(len(self.store.snapshot("GB")["accounts"]), 1)
        with self.assertRaises(DesktopReviewRequired):
            self.store.account(account["id"], "FR")

    def test_delete_account_checks_country_and_tasks_without_reusing_the_id(self):
        device = "a" * 24
        account_id, = self.archive(["delete@example.test"])["ids"]
        self.link(1)
        job, = self.store.enqueue("GB", "vinted.google_register", [account_id])
        with self.assertRaises(DesktopReviewRequired):
            self.store.delete_account("FR", account_id)
        self.assertEqual(self.store.claim([device], 100)["id"], job)
        with self.assertRaises(DesktopReviewRequired):
            self.store.delete_account("GB", account_id)
        self.store.finish(job, "blocked", "Fixture")
        queued, = self.store.enqueue("GB", "vinted.google_register", [account_id])
        self.store.record_xinlan_inventory("GB", "b" * 64, [account_id], [account_id])
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name='fixture' WHERE id=?", (account_id,))
        self.store.save_review("GB", account_id, "fixture", {"state": "visible"})
        self.store.delete_account("GB", account_id)
        snapshot = self.store.snapshot("GB")
        self.assertEqual(snapshot["accounts"], [])
        self.assertEqual(snapshot["imports"][0]["count"], 0)
        jobs = {row["id"]: row for row in snapshot["jobs"]}
        self.assertEqual(jobs[job]["status"], "blocked")
        self.assertIsNone(jobs[job]["account_id"])
        self.assertEqual(jobs[queued]["status"], "cancelled")
        self.assertIsNone(jobs[queued]["account_id"])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM xinlan_receipts").fetchone(), (0,))
            self.assertEqual(db.execute("SELECT count(*) FROM public_review_checks").fetchone(), (0,))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        new_id, = self.archive(["new@example.test"])["ids"]
        self.assertGreater(new_id, account_id)

    def test_recovering_submitted_registration_requires_verified_email_and_persisted_candidate(self):
        device = "a" * 24
        first, second = self.archive(["recover@example.test", "another@example.test"])["ids"]
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET registration_state='review',shop_status='待复核' WHERE id=?", (first,))
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.account_review", [first], device)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.account_review", [second], device, review_candidate="fixture.shop")
        job, = self.store.enqueue("GB", "vinted.account_review", [first], device, review_candidate="fixture.shop")
        self.assertEqual(self.store.claim([device], 100)["id"], job)
        self.store.bind_recorder(job, "fixture-recovery")
        self.assertEqual(self.store.mobile_review_identity("GB", job, device), ("fixture.shop", "recover@example.test"))
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_mobile_review("GB", job, "fixture.shop", "fixture-recovery", None, None)
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_mobile_review("GB", job, "another.shop", "fixture-recovery", None, None, email_verified=True)
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name='FIXTURE.SHOP' WHERE id=?", (second,))
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_mobile_review("GB", job, "fixture.shop", "fixture-recovery", None, None, email_verified=True)
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name=NULL WHERE id=?", (second,))
        self.assertIsNone(self.store.account(first, "GB")["shop_name"])
        self.store.record_mobile_review("GB", job, "fixture.shop", "fixture-recovery", None, None, email_verified=True)
        account = self.store.account(first, "GB")
        self.assertEqual((account["shop_name"], account["registration_state"], account["shop_status"]),
                         ("fixture.shop", "confirmed", "已注册"))
        self.assertIsNone(self.store.account(second, "GB")["shop_name"])

    def test_two_iPhones_and_two_links_run_separate_accounts(self):
        one, two, three = "a" * 24, "b" * 24, "c" * 24
        first, second, third = self.archive([f"{x}@example.test" for x in ("first", "second", "third")])["ids"]
        self.link(1)
        self.link(2)
        self.store.enqueue("GB", "vinted.google_register", [first, second, third])
        a = self.store.claim([one, two, three], 100)
        b = self.store.claim([one, two, three], 100)
        self.assertEqual((a["account_id"], a["device"]), (first, one))
        self.assertEqual((b["account_id"], b["device"]), (second, two))
        self.assertNotEqual(a["link"]["id"], b["link"]["id"])
        self.assertIsNone(self.store.claim([one, two, three], 100))
        self.store.finish(a["id"], "blocked", "Fixture")
        self.assertEqual(self.store.claim([one, two, three], 102)["account_id"], third)

    def test_cooldown_prevents_reuse_even_on_another_device(self):
        one, two = "a" * 24, "b" * 24
        self.link(1)
        self.store.enqueue("GB", "environment.refresh", [], two)
        self.assertIsNone(self.store.claim([one], 100))
        running = self.store.claim([one, two], 100)
        self.assertEqual(running["device"], two)
        self.store.record_refresh_state(running["id"], "pending", 100, 0)
        self.store.record_refresh_state(running["id"], "verified", 101, 0)
        self.store.finish(running["id"], "blocked", "Device follow-up failed after the verified refresh")
        self.store.enqueue("GB", "environment.refresh", [])
        self.assertIsNone(self.store.claim([one, two], 400))
        self.assertEqual(self.store.claim([one, two], 401)["device"], one)

    def test_explicit_refresh_links_queue_independently_and_do_not_move_to_another_phone(self):
        first, second = "a" * 24, "b" * 24
        self.link(1)
        self.link(2)
        link_a, link_b = [row["id"] for row in self.store.snapshot("GB")["links"]]
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("FR", "environment.refresh", [], link_id=link_a)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.reinstall", [], first, link_id=link_a)
        job_a, = self.store.enqueue("GB", "environment.refresh", [], first, link_id=link_a)
        job_b, = self.store.enqueue("GB", "environment.refresh", [], second, link_id=link_b)
        self.assertEqual(self.store.enqueue("GB", "environment.refresh", [], link_id=link_a), [])
        claimed_b = self.store.claim([second], 100)
        self.assertEqual((claimed_b["id"], claimed_b["device"], claimed_b["link"]["id"]), (job_b, second, link_b))
        self.assertIsNone(self.store.claim([second], 101))
        with self.assertRaises(DesktopReviewRequired):
            self.store.claimed_job("GB", job_a)
        claimed_a = self.store.claim([first, second], 102)
        self.assertEqual((claimed_a["id"], claimed_a["device"], claimed_a["link"]["id"]), (job_a, first, link_a))
        self.store.finish(job_b, "blocked", "Test B stopped before refreshing")
        self.assertEqual(self.store.claimed_job("GB", job_a)["link"]["id"], link_a)

    def test_reinstall_is_deduplicated_per_phone_and_never_reassigned(self):
        first, second = "a" * 24, "b" * 24
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.reinstall", [])
        job_a, = self.store.enqueue("GB", "vinted.reinstall", [], first)
        job_b, = self.store.enqueue("GB", "vinted.reinstall", [], second)
        self.assertEqual(self.store.enqueue("FR", "vinted.reinstall", [], first), [])
        self.assertEqual(self.store.claim([second], 100)["id"], job_b)
        self.assertIsNone(self.store.claim([second], 101))
        self.assertEqual(self.store.claim([first, second], 102)["id"], job_a)

    def test_password_maintenance_uses_the_requested_phone_and_keeps_shared_number_order(self):
        first, second = "a" * 24, "b" * 24
        ids = self.archive(["first@example.test", "second@example.test"])["ids"]
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name='verified-shop-' || id")
            db.execute("""INSERT INTO jobs(id,country,action,account_id,status,created_at)
                          VALUES ('old-unassigned','GB','vinted.password_number',?,'queued','2026-12-27')""", (ids[0],))
        self.assertIsNone(self.store.claim([first, second], 100))
        self.assertEqual(self.store.snapshot("GB")["jobs"][0]["status"], "blocked")
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.password_number", [ids[0]])
        job_a, = self.store.enqueue("GB", "vinted.password_number", [ids[0]], first)
        job_b, = self.store.enqueue("GB", "vinted.password_number", [ids[1]], second)
        self.assertEqual(self.store.claim([second], 101)["id"], job_b)
        self.assertIsNone(self.store.claim([first], 102))
        self.store.finish(job_b, "blocked", "fixture")
        self.assertEqual(self.store.claim([first], 103)["id"], job_a)

    def test_legacy_blocked_job_evidence_is_scoped_to_the_job_country_and_a_png(self):
        job, = self.store.enqueue("GB", "vinted.reinstall", [], "a" * 24)
        self.store.claim(["a" * 24], 100)
        self.store.bind_recorder(job, "5a01a260-e611-48e7-b690-b6a401c341bc")
        self.store.finish(job, "blocked", "fixture")
        png = self.path.parent / "fixture.png"
        png.write_bytes(b"\x89PNG\r\n\x1a\nfixture")
        with patch("vinted_automation.desktop_bridge.blocked_evidence_path", return_value=png) as locate:
            self.assertTrue(dispatch(self.store, {"command": "snapshot", "country": "GB"})["jobs"][0]["has_evidence"])
            with self.assertRaises(DesktopReviewRequired):
                dispatch(self.store, {"command": "job-evidence", "country": "FR", "id": job})
            self.assertEqual(dispatch(self.store, {"command": "job-evidence", "country": "GB", "id": job}), str(png.resolve()))
            locate.assert_called_with("5a01a260-e611-48e7-b690-b6a401c341bc")
            png.write_bytes(b"not a PNG")
            with self.assertRaises(DesktopReviewRequired):
                dispatch(self.store, {"command": "job-evidence", "country": "GB", "id": job})

    def test_worker_persists_the_result_before_releasing_the_assignment(self):
        phone = "a" * 24
        job, = self.store.enqueue("GB", "vinted.reinstall", [], phone)
        self.store.claim([phone], 100)
        request = {"command": "run-phone", "country": "GB", "id": job}
        with patch("vinted_automation.desktop_bridge._execute_phone_job", return_value={"status": "passed"}) as execute:
            self.assertEqual(dispatch(self.store, request), {"status": "passed"})
            with self.assertRaises(DesktopReviewRequired):
                dispatch(self.store, request)
        execute.assert_called_once()
        self.assertEqual(self.store.snapshot("GB")["jobs"][0]["status"], "passed")

    def test_interrupted_refresh_keeps_the_link_pending_and_preserves_legacy_jobs(self):
        first, second = "a" * 24, "b" * 24
        self.link(1)
        link = self.store.snapshot("GB")["links"][0]["id"]
        job, = self.store.enqueue("GB", "environment.refresh", [], link_id=link)
        self.store.claim([first], 100)
        self.store.record_refresh_state(job, "pending", 100, 0)
        schema = Path(__file__).resolve().parents[1] / "db" / "schema.sql"
        run_id = "98fa5643-b212-4cb7-a6c7-164bc346e03c"
        with closing(sqlite3.connect(self.path.parent / "recorder.sqlite3")) as recorder, recorder:
            recorder.executescript(schema.read_text(encoding="utf-8"))
            recorder.execute("INSERT INTO test_runs(id,project,flow_name,status) VALUES (?, 'fixture', 'refresh', 'running')",
                             (run_id,))
            recorder.execute("INSERT INTO test_steps(id,run_id,seq,action,status) VALUES ('step', ?, 1, 'refresh', 'running')",
                             (run_id,))
        self.store.bind_recorder(job, run_id)
        with self.store.connection(write=True) as db:
            db.execute("""INSERT INTO jobs(id,country,action,device,status,created_at)
                           VALUES ('old','GB','vinted.reinstall',?,'running','2026-12-27')""", (second,))
        dispatch(self.store, {"command": "recover-interrupted", "activeJobs": [job]})
        self.assertEqual(self.store.claimed_job("GB", job)["status"], "running")
        dispatch(self.store, {"command": "recover-interrupted", "activeJobs": []})
        dispatch(self.store, {"command": "recover-interrupted", "activeJobs": []})
        records = self.store.snapshot("GB")
        self.assertEqual({row["id"]: row["status"] for row in records["jobs"]}, {"old": "running", job: "blocked"})
        self.assertTrue(records["links"][0]["pending_verification"])
        self.assertEqual(records["links"][0]["ready_after"], 0)
        self.assertIsNone(records["links"][0]["job_id"])
        with closing(sqlite3.connect(self.path.parent / "recorder.sqlite3")) as recorder:
            self.assertEqual(recorder.execute("SELECT status,result_code FROM test_runs").fetchone(),
                             ("blocked", "desktop_worker_interrupted"))
            self.assertEqual(recorder.execute("SELECT status,error_type FROM test_steps").fetchone(),
                             ("blocked", "WorkerInterrupted"))

    def test_pending_refresh_blocks_only_its_link_until_the_provider_page_is_read_back(self):
        one, two = "a" * 24, "b" * 24
        self.link(1)
        self.link(2)
        self.store.enqueue("GB", "environment.refresh", [])
        job_a = self.store.claim([one, two], 100)
        self.store.record_refresh_state(job_a["id"], "pending", 100, 0)
        with self.assertRaises(DesktopReviewRequired):
            self.store.refresh_link_for_review("GB", job_a["link"]["id"])
        self.store.finish(job_a["id"], "blocked", "Response unavailable")

        job_b_id, = self.store.enqueue("GB", "environment.refresh", [])
        job_b = self.store.claim([one, two], 101)
        self.assertEqual(job_b["id"], job_b_id)
        self.assertNotEqual(job_b["link"]["id"], job_a["link"]["id"])
        self.store.record_refresh_state(job_b_id, "pending", 101, 0)
        self.store.record_refresh_state(job_b_id, "not-sent", 102, 0)
        self.store.finish(job_b_id, "blocked", "Page was not loaded")
        link_id = job_a["link"]["id"]
        self.assertTrue(self.store.snapshot("GB")["links"][0]["pending_verification"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.refresh_link_for_review("FR", link_id)

        with patch("vinted_automation.actions.environment_refresh.WindowsChromeRefresh") as helper, \
             patch("vinted_automation.desktop_bridge.time.time", return_value=103):
            browser = helper.return_value
            browser.last_result = {"page_loaded": True, "link_valid": True, "cooldown_notice_present": True,
                                   "cooldown_seconds_remaining": 0}
            with self.assertRaises(DesktopReviewRequired):
                _verify_refresh_link(self.store, "GB", link_id)
            browser.last_result["cooldown_seconds_remaining"] = 30
            _verify_refresh_link(self.store, "GB", link_id)
            browser.reload_existing.assert_not_called()
        link_a, link_b = self.store.snapshot("GB")["links"]
        self.assertFalse(link_a["pending_verification"])
        self.assertEqual(link_a["ready_after"], 133)
        self.assertEqual(json.loads(link_a["result"])["job"], job_a["id"])
        self.assertFalse(link_b["pending_verification"])
        self.assertEqual(link_b["ready_after"], 0)
        self.store.enqueue("GB", "environment.refresh", [], link_id=link_a["id"])
        self.assertIsNone(self.store.claim([one], 132))
        self.assertEqual(self.store.claim([one], 133)["device"], one)

    def test_uncertain_registration_needs_review_and_writeback_is_account_bound(self):
        account_id = self.archive(["first@example.test"])["ids"][0]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        safari = AccountBinding(self.store, "GB", account_id, "vinted.safari_register")
        self.assertNotEqual(binding.checkpoint_path(binding.slot), safari.checkpoint_path(safari.slot))
        binding.mark_submitted()
        self.assertIsNone(binding.read()["registration_ui_submitted_at"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.safari_register", [account_id])
        start = datetime(2026, 12, 27, 3, 14, tzinfo=timezone.utc)
        with patch("vinted_automation.desktop_account.datetime", wraps=datetime) as clock:
            clock.now.side_effect = [start, datetime(2026, 12, 27, 3, 35, tzinfo=timezone.utc)]
            binding.record_submission()
            safari.record_submission()
        self.assertEqual(binding.read()["registration_ui_submitted_at"], start.isoformat())
        with self.assertRaises(DesktopReviewRequired):
            binding.update(binding.slot + 1, store_name="fixture", store_password=None,
                           expected_store_password=None, device_number=None, expected_device_number=None)
        binding.update(binding.slot, store_name="fixture", store_password=None,
                       expected_store_password=None, device_number=None, expected_device_number=None)
        self.assertEqual(self.store.account(account_id, "GB")["registration_state"], "confirmed")
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM public_reviews").fetchone()[0], 0)

    def test_submitted_outlook_registration_can_resume_with_original_mail_time(self):
        account_id, = self.archive(["owner@outlook.com"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register",
                                 {"base": "https://bsh.bhdata.com:30015/bhmailer"},
                                 "no-reply@vinted.co.uk")
        binding.mark_submitted()
        binding.record_submission()
        saved = binding.read()["registration_ui_submitted_at"]
        binding.verification_requested_at = None
        with patch("vinted_automation.desktop_mail.desktop_code", return_value="123456") as reader:
            self.assertEqual(binding.read_code("owner@outlook.com"), "123456")
        self.assertEqual(reader.call_args.args[3], datetime.fromisoformat(saved).timestamp())
        binding.mark_code_resent()
        resumed = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        self.assertAlmostEqual(resumed.code_requested_at(), binding.verification_requested_at, places=4)
        self.assertIsNone(resumed.read()["email_verified_at"])
        self.assertNotEqual(resumed.read()["shop_status"], "待验证手机号")
        self.link(1)
        job, = self.store.enqueue("GB", "vinted.google_register", [account_id])
        claimed = self.store.claim(["a" * 24], 100)
        self.assertEqual(claimed["id"], job)
        self.assertEqual(claimed["account_id"], account_id)

    def test_outlook_registration_requires_loaded_mailbox_before_phone_action(self):
        account_id, = self.archive(["owner@outlook.com"])["ids"]
        self.link(1)
        job_id, = self.store.enqueue("GB", "vinted.google_register", [account_id], "a" * 24)
        job = self.store.claim(["a" * 24], 100)
        self.assertEqual(job["id"], job_id)
        phone = {"id": "a" * 24, "udid": "fixture-phone", "ready": True}
        with patch("vinted_automation.desktop_bridge._inventory", return_value=[phone]), \
             patch("vinted_automation.runner.execute_action") as execute:
            with self.assertRaisesRegex(DesktopReviewRequired, "心蓝邮箱连接未就绪"):
                _execute_phone_job(self.store, job, "GB", None)
            execute.assert_not_called()
            _execute_phone_job(self.store, job, "GB", {
                "base": "https://bsh.bhdata.com:30015/bhmailer", "uid": "fixture", "sign": "fixture"})
            execute.assert_called_once()

    def test_phone_gate_confirms_account_with_pending_phone_status(self):
        account_id, other_id = self.archive(["owner@outlook.com", "other@outlook.com"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.mark_submitted()
        binding.record_submission()
        result = binding.complete_at_phone_gate(binding.slot, "verified-shop")
        account = binding.read()
        self.assertEqual(result["shop_status"], "待验证手机号")
        self.assertEqual((account["shop_name"], account["shop_status"], account["registration_state"]),
                         ("verified-shop", "待验证手机号", "confirmed"))
        self.assertIsNotNone(account["email_verified_at"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.google_register", [account_id])
        other = AccountBinding(self.store, "GB", other_id, "vinted.google_register")
        other.mark_submitted()
        other.record_submission()
        with self.assertRaises(DesktopReviewRequired):
            other.complete_at_phone_gate(other.slot, "verified-shop")

    def test_unverified_scheduled_review_keeps_the_last_verified_result(self):
        account_id = self.archive(["first@example.test"])["ids"][0]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.update(binding.slot, store_name="fixture", store_password=None,
                       expected_store_password=None, device_number=None, expected_device_number=None)
        self.store.save_review("GB", account_id, "fixture", {"state": "visible"})
        self.seed_public_review(account_id, "fixture", 1, 2)
        now = 4_000_000_000
        pending = self.store.next_review(now)
        self.store.record_scheduled_review(pending["id"], pending["lease_token"], {"state": "unverified", "reason": "HTTP 429"}, now)
        self.assertIn('"visible"', self.store.snapshot("GB")["accounts"][0]["review_result"])
        check = self.store.snapshot("GB")["accounts"][0]["latest_public_check"]
        self.assertEqual((check["state"], check["source"], check["reason"]), ("unverified", "scheduled", "HTTP 429"))
        next_pending = self.store.next_review(now)
        self.assertNotEqual(next_pending["id"], pending["id"])
        self.store.record_scheduled_review(next_pending["id"], next_pending["lease_token"], {"state": "not-found"}, now)
        self.assertIn('"not-found"', self.store.snapshot("GB")["accounts"][0]["review_result"])
        with self.store.connection() as db:
            row = db.execute("SELECT state,result FROM public_reviews WHERE id=?", (pending["id"],)).fetchone()
        self.assertEqual(row["state"], "done")
        self.assertIn('"unverified"', row["result"])

    def test_public_review_history_refuses_a_stale_country_or_shop_binding(self):
        account_id, = self.archive(["first@example.test"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.update(binding.slot, store_name="fixture", store_password=None,
                       expected_store_password=None, device_number=None, expected_device_number=None)
        self.store.save_review("GB", account_id, "fixture", {"state": "visible"})
        self.seed_public_review(account_id, "fixture", 1)
        now = 4_000_000_000
        due = self.store.next_review(now)
        with self.assertRaises(DesktopReviewRequired):
            self.store.save_review("FR", account_id, "fixture", {"state": "not-found"})
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET shop_name='renamed' WHERE id=?", (account_id,))
        with self.assertRaises(DesktopReviewRequired):
            self.store.save_review("GB", account_id, "fixture", {"state": "not-found"})
        self.store.record_scheduled_review(due["id"], due["lease_token"], {"state": "not-found"}, now)
        row, = self.store.snapshot("GB")["accounts"]
        self.assertIsNone(row["review_result"])
        self.assertIsNone(row["latest_public_check"])
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM public_review_checks").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT state FROM public_reviews WHERE id=?", (due["id"],)).fetchone()[0], "cancelled")

    def test_verified_wallet_plans_follow_the_original_utc_schedule(self):
        account_id, = self.archive(["owner@example.test"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.mark_submitted()
        submitted = datetime(2024, 1, 31, 21, 45, tzinfo=timezone.utc)
        with patch("vinted_automation.desktop_account.datetime", wraps=datetime) as clock:
            clock.now.return_value = submitted
            binding.record_submission()
        binding.update(binding.slot, store_name="fixture.shop", store_password=None,
                       expected_store_password=None, device_number=None, expected_device_number=None)
        day3 = int(datetime(2024, 2, 3, 21, 45, tzinfo=timezone.utc).timestamp())
        month1 = int(datetime(2024, 2, 29, 21, 45, tzinfo=timezone.utc).timestamp())
        self.assertIsNone(self.store.next_review(day3))
        phone = "a" * 24
        for attempt, provider in enumerate(("VintedPay", "MangoPay", "MangoPay", "VintedPay")):
            job, = self.store.enqueue("GB", "vinted.account_review", [account_id], phone)
            self.store.claim([phone], 100)
            run_id = f"fixture-wallet-{attempt}"
            self.store.bind_recorder(job, run_id)
            self.store.record_mobile_review("GB", job, "fixture.shop", run_id, None, provider)
            self.store.finish(job, "passed", None)
            with self.store.connection() as db:
                rows = db.execute("SELECT policy,due_at,state FROM public_reviews ORDER BY due_at").fetchall()
            expected = [("wallet-day3", day3, "pending")]
            if attempt:
                expected.append(("wallet-month1", month1, "pending" if provider == "MangoPay" else "cancelled"))
            self.assertEqual([tuple(row) for row in rows], expected)
        reopened = DesktopStore(self.path)
        self.assertEqual(reopened.snapshot("GB")["accounts"][0]["next_public_review_at"], day3)
        self.assertIsNone(reopened.next_review(day3 - 1))
        due = reopened.next_review(day3)
        self.assertEqual(due["account_id"], account_id)
        self.assertIsNone(self.store.next_review(day3 + 1))
        reclaimed = reopened.next_review(day3 + 180)
        self.assertEqual(reclaimed["id"], due["id"])
        self.assertNotEqual(reclaimed["lease_token"], due["lease_token"])
        self.store.record_scheduled_review(due["id"], due["lease_token"], {"state": "not-found"}, day3 + 180)
        self.assertIsNone(reopened.snapshot("GB")["accounts"][0]["review_result"])
        reopened.set_enabled("GB", account_id, False)
        reopened.record_scheduled_review(reclaimed["id"], reclaimed["lease_token"], {"state": "not-found"}, day3 + 181)
        self.assertIsNone(reopened.next_review(day3 + 182))
        reopened.set_enabled("GB", account_id, True)
        resumed = reopened.next_review(day3 + 183)
        self.assertEqual(resumed["id"], due["id"])
        reopened.record_scheduled_review(resumed["id"], resumed["lease_token"], {"state": "visible"}, day3 + 184)
        self.assertIn('"visible"', self.store.snapshot("GB")["accounts"][0]["review_result"])
        self.assertIsNone(reopened.next_review(month1))

    def test_wallet_review_retries_are_persisted_and_bounded(self):
        account_id, = self.archive(["owner@example.test"])["ids"]
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE accounts SET shop_name='fixture.shop',registration_state='confirmed',shop_status='已封禁',
                               fields=json_set(fields,'$.payment_method','VintedPay'),
                               registration_ui_submitted_at='2026-01-01T00:00:00Z' WHERE id=?""", (account_id,))
            DesktopStore.schedule_wallet_reviews(db, account_id)
        self.store.save_review("GB", account_id, "fixture.shop", {"state": "visible"})
        moment = int(datetime(2026, 1, 4, tzinfo=timezone.utc).timestamp())
        for delay in (900, 1800, None):
            review = self.store.next_review(moment)
            self.store.record_scheduled_review(review["id"], review["lease_token"],
                                               {"state": "unverified", "reason": "HTTP 429"}, moment)
            self.store = DesktopStore(self.path)
            row, = self.store.snapshot("GB")["accounts"]
            self.assertEqual(row["next_public_review_at"], moment + delay if delay else None)
            self.assertEqual(row["latest_public_check"]["state"], "unverified")
            self.assertIn('"visible"', row["review_result"])
            self.assertEqual(row["shop_status"], "已封禁")
            if delay:
                moment += delay
                self.assertIsNone(self.store.next_review(moment - 1))
        self.assertIsNone(self.store.next_review(moment + 3 * 86400))

    def test_wallet_review_migration_supersedes_only_unfinished_old_checks(self):
        account_id, = self.archive(["owner@example.test"])["ids"]
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE accounts SET shop_name='fixture.shop',registration_state='confirmed',
                                  fields=json_set(fields,'$.payment_method','VintedPay'),
                                  registration_ui_submitted_at='2026-01-01T00:00:00Z' WHERE id=?""", (account_id,))
            db.execute("INSERT INTO public_reviews(account_id,username,due_at,state) VALUES (?,'fixture.shop',1,'done')", (account_id,))
            db.execute("INSERT INTO public_reviews(account_id,username,due_at) VALUES (?,'fixture.shop',2)", (account_id,))
            for column in ("policy", "submitted_at", "lease_until", "lease_token", "retry_at", "attempts"):
                db.execute(f"ALTER TABLE public_reviews DROP COLUMN {column}")
        self.store = DesktopStore(self.path)
        day3 = int(datetime(2026, 1, 4, tzinfo=timezone.utc).timestamp())
        with self.store.connection() as db:
            rows = db.execute("SELECT policy,due_at,state FROM public_reviews ORDER BY due_at").fetchall()
        self.assertEqual([tuple(row) for row in rows],
                         [("legacy", 1, "done"), ("legacy", 2, "cancelled"), ("wallet-day3", day3, "pending")])

    def test_mobile_review_is_bound_to_the_selected_phone_account_and_recorder(self):
        target, alternate = "a" * 24, "b" * 24
        account_id, other_id = self.archive(["first@example.test", "second@example.test"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.update(binding.slot, store_name="my.shop", store_password=None, expected_store_password=None,
                       device_number=None, expected_device_number=None)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.account_review", [account_id])
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue("GB", "vinted.account_review", [account_id, other_id], target)
        job_id, = self.store.enqueue("GB", "vinted.account_review", [account_id], target)
        self.assertIsNone(self.store.claim([alternate], 100))
        self.assertEqual(self.store.claim([alternate, target], 100)["device"], target)
        with self.assertRaises(DesktopReviewRequired):
            self.store.mobile_review_identity("GB", job_id, alternate)
        self.assertEqual(self.store.mobile_review_identity("GB", job_id, target), ("my.shop", "first@example.test"))
        self.store.bind_recorder(job_id, "fixture-run")
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_mobile_review("GB", job_id, "myshop", "fixture-run", "已封禁", None)
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_mobile_review("GB", job_id, "my.shop", "other-run", None, "MangoPay")
        self.store.record_mobile_review("GB", job_id, "my.shop", "fixture-run", None, "VintedPay")
        self.store.finish(job_id, "passed", "fixture")
        rows = {row["id"]: row for row in self.store.snapshot("GB")["accounts"]}
        self.assertEqual(rows[account_id]["shop_status"], "已注册")
        self.assertEqual(rows[account_id]["payment_method"], "VintedPay")
        self.assertTrue(rows[account_id]["mobile_reviewed_at"])
        self.assertIsNone(rows[other_id]["mobile_reviewed_at"])

        next_job, = self.store.enqueue("GB", "vinted.account_review", [account_id], target)
        self.assertEqual(self.store.claim([target], 101)["id"], next_job)
        self.store.bind_recorder(next_job, "next-fixture-run")
        self.store.record_mobile_review("GB", next_job, "my.shop", "next-fixture-run", "待验证手机号", "MongoPay")
        self.store.finish(next_job, "passed", "fixture")
        rows = {row["id"]: row for row in self.store.snapshot("GB")["accounts"]}
        self.assertEqual(rows[account_id]["shop_status"], "待验证手机号")
        self.assertEqual(rows[account_id]["payment_method"], "MongoPay")
        self.assertIsNone(rows[other_id]["payment_method"])

    def test_first_mobile_ban_keeps_its_time_and_reuses_the_bound_evidence(self):
        account_id, = self.archive(["first@example.test"])["ids"]
        binding = AccountBinding(self.store, "GB", account_id, "vinted.google_register")
        binding.update(binding.slot, store_name="demo.shop", store_password=None, expected_store_password=None,
                       device_number=None, expected_device_number=None)
        phone = "a" * 24
        first_notice = "2026-12-27T10:30:00+00:00"
        second_notice = "2026-12-27T12:00:00+00:00"
        for timestamp in (first_notice, second_notice):
            job, = self.store.enqueue("GB", "vinted.account_review", [account_id], phone)
            self.store.claim([phone], 100)
            self.store.bind_recorder(job, timestamp)
            with patch("vinted_automation.desktop_store._now", return_value=timestamp):
                self.store.record_mobile_review("GB", job, "demo.shop", timestamp, "已封禁", None)
            self.store.finish(job, "passed", None)
            self.assertEqual(self.store.evidence_job_run("GB", job), timestamp)
            self.assertIsNone(self.store.evidence_job_run("FR", job))
        self.store.save_review("GB", account_id, "demo.shop", {"state": "visible"})
        row, = self.store.snapshot("GB")["accounts"]
        self.assertEqual(row["first_ban_detected_at"], first_notice)
        self.assertEqual(row["mobile_reviewed_at"], second_notice)
        self.assertEqual(row["shop_status"], "已封禁")
        self.assertIsNone(row["registration_ui_submitted_at"])

    def test_appeal_receipt_requires_a_verified_ban_and_the_original_case_and_recorder(self):
        account_id, other_id = self.archive(["first@example.test", "other@example.test"])["ids"]
        phone = "a" * 24
        notice = "https://www.vinted.co.uk/inbox/test-original-notice"
        text = "Synthetic appeal for the original moderation decision."
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue_appeal_receipt("GB", account_id, phone, notice, text)
        for row_id, shop in [(account_id, "fixture.shop"), (other_id, "other.shop")]:
            binding = AccountBinding(self.store, "GB", row_id, "vinted.google_register")
            binding.update(binding.slot, store_name=shop, store_password=None, expected_store_password=None,
                           device_number=None, expected_device_number=None)
            job, = self.store.enqueue("GB", "vinted.account_review", [row_id], phone)
            self.store.claim([phone], 100)
            run_id = f"fixture-ban-{row_id}"
            self.store.bind_recorder(job, run_id)
            with patch("vinted_automation.desktop_store._now", return_value="2020-01-01T00:01:00+00:00"):
                self.store.record_mobile_review("GB", job, shop, run_id, "已封禁", None)
            self.store.finish(job, "passed", None)

        opening, = self.store.enqueue_appeal_open("GB", account_id, phone, notice)
        self.assertEqual(self.store.enqueue_appeal_receipt("GB", account_id, phone, notice, text), [])
        with self.store.connection(write=True) as db:
            for column in ("official_notice_at", "official_notice_shop", "official_notice_recorder_id"):
                db.execute(f"ALTER TABLE appeal_cases DROP COLUMN {column}")
        self.store = DesktopStore(self.store.path)
        self.assertEqual(self.store.claim([phone], 100)["id"], opening)
        self.store.bind_recorder(opening, "fixture-opened")
        with self.store.connection(write=True) as db:
            db.execute("UPDATE accounts SET registration_ui_submitted_at='2020-01-01T00:00:00Z' WHERE id=?", (account_id,))
        for invalid_notice in (
            "2019-12-31T23:59:59Z", "2020-01-01T00:02:00Z", "2099-01-01T00:00:00Z", "01/01/2020 00:00:27",
        ):
            self.assertFalse(self.store.record_appeal_opened("GB", opening, "fixture-opened", "fixture.shop", invalid_notice))
            row = next(row for row in self.store.snapshot("GB")["accounts"] if row["id"] == account_id)
            self.assertIsNone(row["official_ban_notice_at"])
        official_time = "2020-01-01T00:00:27+00:00"
        self.assertTrue(self.store.record_appeal_opened(
            "GB", opening, "fixture-opened", "fixture.shop", "2020-01-01T08:00:27+08:00"))
        self.store.finish(opening, "passed", None)
        self.store = DesktopStore(self.store.path)
        accounts = {row["id"]: row for row in self.store.snapshot("GB")["accounts"]}
        self.assertIsNotNone(accounts[account_id]["appeal_opened_at"])
        self.assertIsNone(accounts[account_id]["appeal_receipt_at"])
        self.assertEqual(accounts[account_id]["appeal_handoff_job_id"], opening)
        self.assertEqual(accounts[account_id]["official_ban_notice_at"], official_time)
        self.assertIsNone(accounts[other_id]["official_ban_notice_at"])
        with self.assertRaises(DesktopReviewRequired):
            self.store.release_appeal_handoff("FR", opening)
        other_device = "b" * 24
        waiting, = self.store.enqueue("GB", "vinted.reinstall", [], phone)
        independent, = self.store.enqueue("GB", "vinted.reinstall", [], other_device)
        self.assertEqual(self.store.claim([phone, other_device], 100)["id"], independent)
        self.assertIsNone(self.store.claim([phone], 100))

        job, = self.store.enqueue_appeal_receipt("GB", account_id, phone, notice, text)
        self.assertEqual(self.store.enqueue_appeal_receipt("GB", account_id, phone, notice, text), [])
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue_appeal_receipt("GB", other_id, phone, notice, text)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue_appeal_receipt("FR", account_id, phone, notice, text)
        self.assertEqual(self.store.claim([phone], 100)["id"], job)
        subject = self.store.appeal_receipt_subject("GB", job)
        self.assertEqual(subject["conversation"], "test-original-notice")
        self.assertEqual(subject["body_digest"], hashlib.sha256(text.encode()).hexdigest())
        self.store.bind_recorder(job, "fixture-receipt")
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_appeal_receipt("GB", job, "another-run", "fixture.shop")
        with self.assertRaises(DesktopReviewRequired):
            self.store.record_appeal_receipt("GB", job, "fixture-receipt", "other.shop")
        self.assertFalse(self.store.record_appeal_receipt(
            "GB", job, "fixture-receipt", "fixture.shop", "2020-01-01T00:00:28Z"))
        self.store.finish(job, "passed", None)
        accounts = {row["id"]: row for row in self.store.snapshot("GB")["accounts"]}
        self.assertIsNotNone(accounts[account_id]["appeal_receipt_at"])
        self.assertEqual(accounts[account_id]["shop_status"], "已封禁")
        self.assertEqual(accounts[account_id]["official_ban_notice_at"], official_time)
        self.assertIsNone(accounts[other_id]["appeal_receipt_at"])
        self.assertIsNone(accounts[account_id]["appeal_handoff_job_id"])
        self.assertEqual(self.store.claim([phone], 101)["id"], waiting)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue_appeal_receipt("GB", account_id, phone, notice, text)
        with self.assertRaises(DesktopReviewRequired):
            self.store.enqueue_appeal_open("GB", account_id, phone, notice)
        with self.store.connection(write=True) as db:
            saved = db.execute("SELECT official_notice_recorder_id FROM appeal_cases").fetchone()
            self.assertEqual(saved["official_notice_recorder_id"], "fixture-opened")
            db.execute("UPDATE accounts SET shop_name='renamed.shop' WHERE id=?", (account_id,))
        row = next(row for row in self.store.snapshot("GB")["accounts"] if row["id"] == account_id)
        self.assertIsNone(row["official_ban_notice_at"])
