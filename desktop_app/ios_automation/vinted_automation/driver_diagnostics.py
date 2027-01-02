"""Preserve driver failures without recording credentials, input values or page sources."""
import json
import re

from db.client import sanitize_diagnostic


_PRIVATE_KEY = re.compile(
    r'password|passwd|secret|token|cookie|authorization|credential|verification.?code|'
    r'api.?key|request.?body|payload|page.?source|screenshot|^text$|^keys$|^args$|^arguments$', re.I)
_PRIVATE_TEXT = re.compile(
    r'''(?i)(["']?(?:password|passwd|secret|token|cookie|authorization|credential|verification[_ -]?code|api[_ -]?key|text|keys)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)''')


def sanitized_driver_value(value):
    if isinstance(value, dict):
        return {str(key): '[redacted]' if (_PRIVATE_KEY.search(str(key)) or
                    str(key) == 'value' and not (isinstance(item, dict) and 'error' in item)) else sanitized_driver_value(item)
                for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [sanitized_driver_value(item) for item in value]
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            parsed = None
        if isinstance(parsed, (dict, list)):
            return sanitized_driver_value(parsed)
        text = sanitize_diagnostic(value, limit=len(value))
        return _PRIVATE_TEXT.sub(r'\1[redacted]', text)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return sanitized_driver_value(str(value))


def driver_evidence(client, error=None):
    from .diagnostics import log_path
    route = getattr(client, 'device_route', None)
    return sanitized_driver_value({
        'device_udid': getattr(client, 'udid', None),
        'product_type': getattr(client, 'product_type', None),
        'ios_version': getattr(client, 'platform_version', None),
        'device_route': getattr(route, 'id', None),
        'session_id': getattr(client, 'session_id', None),
        'transport_uncertain':getattr(client,'transport_uncertain',False),
        'source_unavailable':getattr(client,'source_unavailable',False),
        'driver_log_path':log_path(),
        'driver_diagnostics': getattr(error, 'diagnostics', {}) if error else {},
        'app_store_startup': getattr(client, 'app_store_startup', None),
    })
