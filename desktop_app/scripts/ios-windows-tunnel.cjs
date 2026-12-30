// Preserve the verified Windows point-to-point adapter adjustment in every bundle.
const marker = '// AutoVinted: process-owned point-to-point TUN only';
exports.patchWindowsTunnel = source => {
  if (source.includes(marker)) return source;
  const target = '        await addIpv6Address(interfaceName, address);';
  if (source.split(target).length !== 2) throw new Error('Unexpected Windows TUN backend; review the pinned toolchain.');
  return source.replace(target, () => [
    '        ' + marker,
    "        if (!new RegExp('^appium-tun' + process.pid + '-[0-9]+$').test(interfaceName)) {",
    "            throw new TunTapError('Expected the current process temporary Appium adapter');",
    '        }',
    "        await execFileAsync('netsh', [",
    "            'interface', 'ipv6', 'set', 'interface', 'interface=' + interfaceName,",
    "            'dadtransmits=0', 'store=active',",
    '        ]);',
    target,
  ].join('\n'));
};
