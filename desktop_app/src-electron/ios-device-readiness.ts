type DeviceIdentity = { productType: string | null; osVersion: string | null };

export const iosDeviceRoute = (device: DeviceIdentity) => ({
  'iPhone12,1/18.1.1': 'iphone11-ios18.1.1-native-v1',
  'iPhone12,1/18.5': 'iphone11-ios18.5-native-v1',
  'iPhone13,2/16.6': 'iphone12-ios16.6-legacy-v1',
} as Record<string, string>)[`${device.productType}/${device.osVersion}`] ?? null;

export const supportedIosDevice = (device: DeviceIdentity) => Boolean(iosDeviceRoute(device));

// Connection support alone does not qualify a route for unattended registration.
export const productionIosDevice = (device: DeviceIdentity) =>
  ['iphone11-ios18.5-native-v1', 'iphone12-ios16.6-legacy-v1'].includes(iosDeviceRoute(device) ?? '');

export const iosAutomationReadiness = (device: DeviceIdentity) => productionIosDevice(device) ? 'production' :
  supportedIosDevice(device) ? 'adapting' : 'unsupported';
