"""Explicit routes for observed physical model/iOS combinations."""
from dataclasses import dataclass
from .wda import WDAError
@dataclass(frozen=True)
class DeviceRoute:
    id:str
    transport:str
    wlan_row:str
    wifi_marker:str
    store_redownload:bool
    amg_strategy:str
    saved_wifi_fallback:bool=False
    shadowrocket_touch:str='native'
    vinted_checkbox_touch:str='native'
    app_store_attach_timeout_seconds:int|None=None
    app_store_launch_recovery:bool=False
    session_timeout_seconds:int|None=None
    source_timeout_seconds:int|None=None
    wda_response_timeout_ms:int|None=None
    reuse_app_session:bool=False
ROUTES={
    ('iPhone12,1','18.1.1'):DeviceRoute('iphone11-ios18.1.1-native-v1','remotexpc','button','checkmark',False,'native-ax',
                                       app_store_attach_timeout_seconds=90,app_store_launch_recovery=True),
    ('iPhone12,1','18.5'):DeviceRoute('iphone11-ios18.5-native-v1','remotexpc','button','checkmark',False,'native-ax',
                                     app_store_attach_timeout_seconds=90,session_timeout_seconds=90,
                                     source_timeout_seconds=60,wda_response_timeout_ms=45000,reuse_app_session=True),
    ('iPhone13,2','16.6'):DeviceRoute('iphone12-ios16.6-legacy-v1','legacy-usb','cell','selected',True,'springboard-ocr',True,'live-frame','screenshot-square'),
}
def resolve_device_route(product_type,os_version):
    route=ROUTES.get((product_type,os_version))
    if route is None:raise WDAError(f'No verified route for {product_type or "unknown model"} / iOS {os_version or "unknown"}')
    return route
