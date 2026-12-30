# Apple Devices and iTunes can host usbmux without the same Windows service name.
# Require a valid ListDevices response; an open TCP port alone proves nothing.
function Read-AppleUsbBytes([System.IO.Stream]$Stream, [int]$Length) {
  if ($Length -lt 0 -or $Length -gt 1048576) { throw 'Invalid Apple USB packet length.' }
  $bytes = New-Object byte[] $Length
  $offset = 0
  while ($offset -lt $Length) {
    $count = $Stream.Read($bytes, $offset, $Length - $offset)
    if ($count -eq 0) { throw 'Apple USB connection closed.' }
    $offset += $count
  }
  return ,$bytes
}

function Get-AppleUsbState([int]$Port = 27015) {
  $client = New-Object System.Net.Sockets.TcpClient
  $connected = $false
  $pending = $null
  try {
    $pending = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (!$pending.AsyncWaitHandle.WaitOne(1500)) { return 'unavailable' }
    $client.EndConnect($pending)
    $connected = $true
    $stream = $client.GetStream()
    $stream.ReadTimeout = 1500
    $stream.WriteTimeout = 1500
    $payload = [Text.Encoding]::UTF8.GetBytes('<plist version="1.0"><dict><key>MessageType</key><string>ListDevices</string><key>ProgName</key><string>AutoVinted</string><key>ClientVersionString</key><string>AutoVinted</string></dict></plist>')
    $header = [BitConverter]::GetBytes([uint32](16 + $payload.Length)) +
      [BitConverter]::GetBytes([uint32]1) + [BitConverter]::GetBytes([uint32]8) + [BitConverter]::GetBytes([uint32]1)
    $stream.Write($header, 0, $header.Length)
    $stream.Write($payload, 0, $payload.Length)
    $response = Read-AppleUsbBytes $stream 16
    $length = [BitConverter]::ToUInt32($response, 0)
    if ($length -lt 16 -or $length -gt 1048576 -or
        [BitConverter]::ToUInt32($response, 4) -ne 1 -or
        [BitConverter]::ToUInt32($response, 8) -ne 8 -or
        [BitConverter]::ToUInt32($response, 12) -ne 1) { throw 'Invalid Apple USB header.' }
    $body = Read-AppleUsbBytes $stream ($length - 16)
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Ignore
    $settings.XmlResolver = $null
    $reader = [System.Xml.XmlReader]::Create((New-Object System.IO.StringReader([Text.Encoding]::UTF8.GetString($body))), $settings)
    try {
      $document = New-Object System.Xml.XmlDocument
      $document.XmlResolver = $null
      $document.Load($reader)
      if (!$document.SelectSingleNode('/plist/dict/key[text()="DeviceList"]/following-sibling::*[1][self::array]')) {
        throw 'Apple USB did not return a device list.'
      }
    } finally { $reader.Dispose() }
    return 'ready'
  } catch {
    if (!$connected) { return 'unavailable' }
    return 'unknown'
  } finally {
    if ($pending) { $pending.AsyncWaitHandle.Close() }
    $client.Close()
  }
}

function Get-AppleHostStatus {
  $usb = Get-AppleUsbState
  if ($usb -eq 'ready') { return @{ appleService = 'running'; appleUsb = $usb } }
  if ($usb -eq 'unknown') { return @{ appleService = 'unknown'; appleUsb = $usb } }
  try {
    $service = Get-Service | Where-Object { $_.Name -eq 'Apple Mobile Device Service' } | Select-Object -First 1
    if ($service) {
      $state = if ($service.Status -eq 'Running') { 'running' } else { 'stopped' }
    } elseif (Get-AppxPackage -Name 'AppleInc.AppleDevices' -ErrorAction Stop) {
      # Installed Store app with no responding USB endpoint is not a missing install.
      $state = 'unknown'
    } else { $state = 'missing' }
  } catch { $state = 'unknown' }
  return @{ appleService = $state; appleUsb = $usb }
}
