"""Read all initial usbmux attach events without changing drivers or pairing."""
import importlib.util
import json
from pathlib import Path
import plistlib
import struct
import time

spec=importlib.util.spec_from_file_location('inventory',Path(__file__).with_name('ios-usb-inventory.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
events=[]
with module.apple_service() as stream:
    stream.settimeout(3)
    module.usbmux_request(stream,'Listen')
    deadline=time.monotonic()+6
    while time.monotonic()<deadline:
        try:
            size,version,protocol,tag=struct.unpack('<IIII',module.read_exact(stream,16))
            if version!=1 or protocol!=8:raise ValueError('Unexpected event protocol')
            event=plistlib.loads(module.read_exact(stream,size-16))
            props=event.get('Properties',{})
            events.append({'type':event.get('MessageType'),'deviceId':event.get('DeviceID'),
                           'udid':props.get('SerialNumber'),'connectionType':props.get('ConnectionType')})
        except TimeoutError:
            break
print(json.dumps({'events':events,'inventory':module.inventory()},ensure_ascii=True),flush=True)
