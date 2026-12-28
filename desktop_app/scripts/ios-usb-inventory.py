"""Read USB identities and public device properties from Apple Mobile Device Service."""

import concurrent.futures
import json
import plistlib
import socket
import struct
import sys


def read_exact(stream, size):
    if not 0 <= size <= 1024 * 1024:
        raise ValueError("invalid response size")
    result = bytearray()
    while len(result) < size:
        chunk = stream.recv(size - len(result))
        if not chunk:
            raise OSError("connection closed")
        result.extend(chunk)
    return bytes(result)


def apple_service():
    return socket.create_connection(("127.0.0.1", 27015), timeout=2)


def usbmux_request(stream, message, **fields):
    payload = plistlib.dumps(dict(MessageType=message, ProgName="AutoVinted",
                                  ClientVersionString="AutoVinted", **fields))
    stream.sendall(struct.pack("<IIII", 16 + len(payload), 1, 8, 1) + payload)
    size, version, protocol, tag = struct.unpack("<IIII", read_exact(stream, 16))
    if (version, protocol, tag) != (1, 8, 1):
        raise ValueError("invalid usbmux response")
    return plistlib.loads(read_exact(stream, size - 16))


def get_public_value(stream, key):
    data = plistlib.dumps({"Label": "AutoVinted", "Request": "GetValue", "Key": key})
    stream.sendall(struct.pack(">I", len(data)) + data)
    size, = struct.unpack(">I", read_exact(stream, 4))
    result = plistlib.loads(read_exact(stream, size)).get("Value")
    return result.strip() if isinstance(result, str) and result.strip() else None


def inspect_device(item):
    udid, device_id = item
    row = {"udid": udid, "name": "Apple USB 设备", "osVersion": None, "productType": None}
    try:
        with apple_service() as stream:
            response = usbmux_request(stream, "Connect", DeviceID=device_id, PortNumber=socket.htons(62078))
            if response.get("Number") != 0:
                return row
            row["productType"] = get_public_value(stream, "ProductType")
            if row["productType"] and not row["productType"].startswith("iPhone"):
                return None
            row["name"] = get_public_value(stream, "DeviceName") or row["productType"] or row["name"]
            row["osVersion"] = get_public_value(stream, "ProductVersion")
    except (OSError, ValueError, plistlib.InvalidFileException):
        # A locked or newly unplugged device can still have been present in the enumeration.
        pass
    return row


def usb_identities(response):
    rows = response.get("DeviceList")
    if not isinstance(rows, list):
        raise ValueError("missing USB device list")
    devices = {}
    for item in rows:
        props = item["Properties"]
        if props.get("ConnectionType") != "USB":
            continue
        udid = props["SerialNumber"]
        device_id = item["DeviceID"]
        if not isinstance(udid, str) or not udid.strip() or not isinstance(device_id, int):
            raise ValueError("invalid USB identity")
        devices.setdefault(udid.casefold(), (udid, device_id))
    return [devices[key] for key in sorted(devices)]


def inventory():
    with apple_service() as stream:
        devices = usb_identities(usbmux_request(stream, "ListDevices"))
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        return [row for row in executor.map(inspect_device, devices) if row is not None]


if __name__ == "__main__":
    try:
        print(json.dumps(inventory(), ensure_ascii=True))
    except (OSError, KeyError, TypeError, ValueError, plistlib.InvalidFileException):
        sys.exit(1)
