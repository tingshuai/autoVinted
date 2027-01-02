/** Keep backend faults, never typed arguments, protocol objects or raw page content. */
export function safeBackendMessage(parts) {
  let message=parts.map(value=>typeof value==='string'?value:value instanceof Error?(value.stack??value.message):
    '[structured payload omitted]').join(' ').replace(/\u001b\[[0-9;]*m/g,'');
  if (/<(?:\?xml|XCUIElement|AppiumAUT)/i.test(message))return '[page structure omitted]';
  const filtered=message.replace(/https?:\/\/[^\s"'<>]+/gi,'[url]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email]')
    .replace(/(["']).*?\1/g,'[quoted]')
    .replace(/\{[^]*$/g,'[structured payload omitted]')
    .replace(/\b(?:password|token|secret|authorization|cookie|sign|uid|text|value|keys)\s*[:=]\s*\S+/gi,'[private parameter]')
    .replace(/\b[A-Za-z0-9+/=_-]{40,}\b/g,'[opaque data]')
    .replace(/(?<![A-Za-z0-9-])\d{4,8}(?![A-Za-z0-9-])/g,'[digits]');
  return filtered.length<=32768?filtered:filtered.slice(0,32768)+` [truncated; original_chars=${filtered.length}]`;
}

export function createBackendLogger(write=line=>process.stderr.write(line)) {
  return Object.fromEntries(['debug','info','warn','error'].map(level=>[level,(...parts)=>{
    write(JSON.stringify({event:'wda_host',at:new Date().toISOString(),level,message:safeBackendMessage(parts)})+'\n');
  }]));
}
