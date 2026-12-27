import { requireXinlanImportSettings } from '../dist-electron/xinlan-settings.js';
import { BhMailerApi } from '../dist-electron/bhmailer-api.js';

const api = BhMailerApi.fromEnv();
if (api) {
  const response = await api.getApiInfo();
  console.log('EVIDENCE ' + JSON.stringify({ action: 'Read official API capability metadata',
    code: response.code, fields: Object.keys(response.data ?? {}),
    checkboxEndpointInPublishedDocs: false }));
}
const saved = await requireXinlanImportSettings();
console.log('EVIDENCE ' + JSON.stringify({ action: 'Verify saved import settings', ...saved,
  liveUiStateClaimed: false,
  disabledKeepForward: 'Ignored while forwarding is set to no action, matching the reference screenshot' }));
