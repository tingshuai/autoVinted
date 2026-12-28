import importlib.util
import plistlib
import struct
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


script = Path(__file__).resolve().parents[1] / "scripts" / "ios-usb-inventory.py"
spec = importlib.util.spec_from_file_location("ios_usb_inventory", script)
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)


def entry(serial, device_id, connection="USB"):
    return {"DeviceID": device_id, "Properties": {"ConnectionType": connection, "SerialNumber": serial}}


class InventoryTests(unittest.TestCase):
    def test_separate_usb_devices_ignore_network_and_duplicate_identity(self):
        rows = [entry("A12", 7), entry("b34", 8), entry("a12", 9), entry("c56", 10, "Network")]
        self.assertEqual(inventory.usb_identities({"DeviceList": rows}), [("A12", 7), ("b34", 8)])

    def test_empty_enumeration_is_distinct_from_protocol_failure(self):
        self.assertEqual(inventory.usb_identities({"DeviceList": []}), [])
        with self.assertRaises(ValueError):
            inventory.usb_identities({"MessageType": "Result", "Number": 1})

    def test_mux_parser_accepts_fragmented_packets_and_checks_tag(self):
        payload = plistlib.dumps({"DeviceList": []})
        header = struct.pack("<IIII", len(payload) + 16, 1, 8, 1)
        stream = Mock()
        stream.recv.side_effect = [header[:4], header[4:], payload[:1], payload[1:]]
        self.assertEqual(inventory.usbmux_request(stream, "ListDevices"), {"DeviceList": []})
        stream.recv.side_effect = [struct.pack("<IIII", 16, 1, 8, 9)]
        with self.assertRaises(ValueError):
            inventory.usbmux_request(stream, "ListDevices")

    @patch.object(inventory, "apple_service")
    @patch.object(inventory, "usbmux_request", return_value={"Number": 0})
    @patch.object(inventory, "get_public_value", side_effect=["iPhone12,1", "测试手机", "18.5"])
    def test_phone_public_metadata_without_device_session(self, values, mux, service):
        device = inventory.inspect_device(("serial", 1))
        self.assertEqual(device, {"udid": "serial", "name": "测试手机", "osVersion": "18.5",
                                  "productType": "iPhone12,1"})
        self.assertEqual([call.args[1] for call in values.call_args_list],
                         ["ProductType", "DeviceName", "ProductVersion"])
        self.assertEqual(mux.call_args.args[1], "Connect")

    @patch.object(inventory, "apple_service", side_effect=ConnectionRefusedError)
    def test_partial_metadata_does_not_remove_enumerated_device(self, service):
        device = inventory.inspect_device(("serial", 1))
        self.assertEqual(device["udid"], "serial")
        self.assertIsNone(device["osVersion"])
        self.assertIsNone(device["productType"])

    @patch.object(inventory, "apple_service")
    @patch.object(inventory, "usbmux_request", return_value={"Number": 0})
    @patch.object(inventory, "get_public_value", return_value="iPad8,1")
    def test_known_non_phone_is_excluded(self, values, mux, service):
        self.assertIsNone(inventory.inspect_device(("serial", 1)))


if __name__ == "__main__":
    unittest.main()
