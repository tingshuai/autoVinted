export const iosDeviceRoute = (device) => ({
    'iPhone12,1/18.1.1': 'iphone11-ios18.1.1-native-v1',
    'iPhone12,1/18.5': 'iphone11-ios18.5-native-v1',
    'iPhone13,2/16.6': 'iphone12-ios16.6-legacy-v1',
}[`${device.productType}/${device.osVersion}`] ?? null);
export const supportedIosDevice = (device) => Boolean(iosDeviceRoute(device));
// Connection support alone does not qualify a route for unattended registration.
export const productionIosDevice = (device) =>
    ['iphone11-ios18.5-native-v1', 'iphone12-ios16.6-legacy-v1'].includes(iosDeviceRoute(device) ?? '');
export const iosAutomationReadiness = (device) => productionIosDevice(device) ? 'production' :
    supportedIosDevice(device) ? 'adapting' : 'unsupported';
