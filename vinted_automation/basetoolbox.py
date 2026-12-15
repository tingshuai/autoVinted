"""Short-lived TOTP transfer through the user's already-open BaseToolbox tab."""

from __future__ import annotations

import subprocess

from .actions.tencent_docs import _as_string, TencentDocsReviewRequired


def generate_otp_in_open_chrome(seed_or_uri: str) -> str:
    """Paste the selected row's 2FA value into the exact authorized browser page.

    The value is sent over osascript stdin and the transient clipboard only. It
    is never included in arguments, output, exceptions, or Recorder evidence.
    """
    if not seed_or_uri or any(ord(char) < 32 for char in seed_or_uri):
        raise TencentDocsReviewRequired("The selected account has no usable 2FA value")
    script = '''use scripting additions
set seedValue to __SEED__
set targetTab to missing value
set oldClipboard to ""
set haveClipboard to false
set otpValue to ""
try
  set oldClipboard to the clipboard
  set haveClipboard to true
end try
try
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        set tabURL to URL of t
        if tabURL starts with "https://basetoolbox.com/zh/2fa/" then
          set targetTab to t
          set active tab index of w to (index of t)
          set index of w to 1
          exit repeat
        end if
      end repeat
      if targetTab is not missing value then exit repeat
    end repeat
    if targetTab is missing value then return "target_tab_missing"
    activate
    set pageInfo to execute javascript "(() => {const u=new URL(location.href); if(u.hostname!=='basetoolbox.com'||u.pathname!=='/zh/2fa/')return 'wrong_page'; const f=[...document.querySelectorAll('input:not([type=hidden]),textarea')].filter(e=>e.offsetParent!==null); const m=f.filter(e=>/2fa|totp|secret|key|密钥|密碼|密码|验证器/i.test([e.id,e.name,e.placeholder,e.getAttribute('aria-label')].join(' '))); if(m.length===1)return 'ready'; if(m.length===0&&f.length===1)return 'ready_single'; return 'input_ambiguous';})()" in targetTab
    if pageInfo is not "ready" and pageInfo is not "ready_single" then return pageInfo
    set the clipboard to seedValue
    execute javascript "(() => {const f=[...document.querySelectorAll('input:not([type=hidden]),textarea')].filter(e=>e.offsetParent!==null); const m=f.filter(e=>/2fa|totp|secret|key|密钥|密碼|密码|验证器/i.test([e.id,e.name,e.placeholder,e.getAttribute('aria-label')].join(' '))); const x=m.length===1?m[0]:(m.length===0&&f.length===1?f[0]:null); if(!x)return 'input_ambiguous'; x.focus(); x.click(); return 'focused';})()" in targetTab
    delay 0.2
    tell application "System Events" to keystroke "v" using {command down}
    delay 1
    set codeValue to ""
    repeat with attempt from 1 to 30
      set codeValue to execute javascript "(() => {const visible=e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length); const es=[...document.querySelectorAll('input,textarea,[role=textbox],button,[role=button],output,code,span,div')].filter(visible); const codes=[]; for(const e of es){const a=[e.value||'',e.innerText||e.textContent||''].join(' ').trim(); const z=a.match(/(?:^|\\D)(\\d{3}\\s?\\d{3})(?:\\D|$)/); if(z){const c=z[1].replace(/\\s/g,''); if(!codes.includes(c))codes.push(c)}} return codes.length===1?codes[0]:(codes.length>1?'otp_ambiguous':'');})()" in targetTab
      if length of codeValue is 6 then exit repeat
      delay 0.5
    end repeat
    if codeValue is not "" then set the clipboard to codeValue
  end tell
on error
  set otpValue to "browser_error"
end try
if haveClipboard then
  try
    set the clipboard to oldClipboard
  end try
end if
if otpValue is "browser_error" then return otpValue
return codeValue'''.replace("__SEED__", _as_string(seed_or_uri))
    try:
        result = subprocess.run(["osascript", "-"], input=script, capture_output=True,
                                text=True, timeout=30, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise TencentDocsReviewRequired("The authorized 2FA page could not be reached") from exc
    if result.returncode:
        raise TencentDocsReviewRequired("The authorized 2FA page could not be used")
    value = result.stdout.strip()
    if len(value) == 6 and value.isdigit():
        return value
    messages = {
        "target_tab_missing": "The already-open BaseToolbox 2FA tab was not found",
        "wrong_page": "The active tab did not match the authorized BaseToolbox 2FA page",
        "input_ambiguous": "The BaseToolbox 2FA input could not be uniquely identified",
        "otp_ambiguous": "The BaseToolbox page produced an ambiguous verification code",
        "browser_error": "Chrome could not complete the authorized 2FA page operation",
    }
    raise TencentDocsReviewRequired(messages.get(value, "BaseToolbox did not produce one six-digit code"))


__all__ = ["generate_otp_in_open_chrome"]
