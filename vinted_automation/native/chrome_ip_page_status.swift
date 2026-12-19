import AppKit
import ApplicationServices
import Foundation
import Network

func attribute(_ element: AXUIElement, _ name: String) -> Any? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
        return nil
    }
    return value
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    guard let value = attribute(element, kAXChildrenAttribute as String) as? [AXUIElement] else {
        return []
    }
    return value
}

func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name) else { return nil }
    let result = value as! AXUIElement
    return result
}

func collectWebAreas(_ element: AXUIElement, into output: inout [AXUIElement], depth: Int = 0) {
    guard depth < 24 else { return }
    let role = attribute(element, kAXRoleAttribute as String) as? String
    if role == "AXWebArea" { output.append(element) }
    for child in children(element) {
        collectWebAreas(child, into: &output, depth: depth + 1)
    }
}

func collectVisibleText(_ element: AXUIElement, into output: inout [String], depth: Int = 0) {
    guard depth < 32 else { return }
    let role = attribute(element, kAXRoleAttribute as String) as? String ?? ""
    if role == "AXStaticText" || role == "AXHeading" {
        for key in [kAXValueAttribute as String, kAXTitleAttribute as String] {
            if let text = attribute(element, key) as? String, !text.isEmpty {
                output.append(text)
            }
        }
    }
    for child in children(element) {
        collectVisibleText(child, into: &output, depth: depth + 1)
    }
}

func canonicalIPv6(_ input: String) -> String? {
    guard let address = IPv6Address(input) else { return nil }
    return address.rawValue.map { String(format: "%02x", $0) }.joined()
}

guard let chrome = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first else {
    print("chrome_not_running")
    exit(2)
}
guard AXIsProcessTrusted() else {
    print("accessibility_permission_required|helper_bundle=\(Bundle.main.bundleIdentifier ?? "unbundled")")
    exit(4)
}
let app = AXUIElementCreateApplication(chrome.processIdentifier)
// Chrome can accept the Apple Event and finish tab loading while macOS still
// considers another app frontmost. Its AX window query may then be empty or
// point at a stale window. Bring the already selected Chrome window forward
// and wait for the process-level activation handoff before reading AX.
_ = chrome.activate(options: [.activateIgnoringOtherApps])
var chromeIsFrontmost = false
for attempt in 0..<20 {
    chromeIsFrontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == chrome.processIdentifier
    if chromeIsFrontmost { break }
    if attempt < 19 { Thread.sleep(forTimeInterval: 0.25) }
}
guard chromeIsFrontmost else {
    print("chrome_activation_not_completed")
    exit(3)
}
// Even after activation, macOS may need a short interval to publish the AX
// window. Retry the handoff instead of reporting an inaccessible page.
var window: AXUIElement?
for attempt in 0..<20 {
    window = elementAttribute(app, kAXFocusedWindowAttribute as String)
        ?? elementAttribute(app, kAXMainWindowAttribute as String)
    if window != nil { break }
    if attempt < 19 { Thread.sleep(forTimeInterval: 0.25) }
}
var usedTopWindowFallback = false
var windows: [AXUIElement] = []
if window == nil {
    windows = attribute(app, kAXWindowsAttribute as String) as? [AXUIElement] ?? []
    // AXFocusedWindow/AXMainWindow can be temporarily empty even after Chrome
    // is frontmost. AXWindows is ordered front to back; accept its first
    // window only when it exposes one web area carrying the IP page's known
    // semantic cues. This prevents accidentally reading the console window.
    if let topWindow = windows.first {
        var topAreas: [AXUIElement] = []
        collectWebAreas(topWindow, into: &topAreas)
        if topAreas.count == 1, let topArea = topAreas.first {
            var topText: [String] = []
            collectVisibleText(topArea, into: &topText)
            let joined = topText.joined(separator: " ")
            let hasRefreshCue = joined.contains("链接有效") || joined.contains("IP 已更换") ||
                joined.contains("现在可以再次更换") || joined.contains("已可以再次更换") ||
                joined.contains("后可再次更换") || joined.contains("暂不可再次更换")
            if hasRefreshCue {
                window = topWindow
                usedTopWindowFallback = true
            }
        }
    }
}
guard let window else {
    var focused: CFTypeRef?
    var main: CFTypeRef?
    let focusedError = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focused)
    let mainError = AXUIElementCopyAttributeValue(app, kAXMainWindowAttribute as CFString, &main)
    if windows.isEmpty {
        windows = attribute(app, kAXWindowsAttribute as String) as? [AXUIElement] ?? []
    }
    print("chrome_window_not_accessible|ax_trusted=\(AXIsProcessTrusted())|frontmost=\(NSWorkspace.shared.frontmostApplication?.processIdentifier == chrome.processIdentifier)|focused_error=\(focusedError.rawValue)|main_error=\(mainError.rawValue)|windows_count=\(windows.count)|top_window_fallback=false")
    exit(3)
}
// Chrome's AXWebArea title varies by locale and Chrome version. The caller
// has already selected the existing tab by exact authorized host/path through
// Chrome Apple Events; require exactly one web area in that focused window,
// then validate the page's visible result text below.
var webAreas: [AXUIElement] = []
for attempt in 0..<12 {
    webAreas.removeAll(keepingCapacity: true)
    collectWebAreas(window, into: &webAreas)
    if !webAreas.isEmpty { break }
    if attempt < 11 { Thread.sleep(forTimeInterval: 0.25) }
}
guard webAreas.count == 1, let webArea = webAreas.first else {
    print(webAreas.isEmpty ? "authorized_page_not_accessible" : "ambiguous_active_web_area")
    exit(3)
}

var pageText: [String] = []
collectVisibleText(webArea, into: &pageText)
let text = pageText.joined(separator: " ").replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
let linkValid = text.contains("链接有效")
let ipChanged = text.range(of: "IP\\s*已更换", options: .regularExpression) != nil
let pattern = try! NSRegularExpression(pattern: "[0-9A-Fa-f:]{3,}")
let range = NSRange(text.startIndex..<text.endIndex, in: text)
let candidates = pattern.matches(in: text, range: range).compactMap {
    Range($0.range, in: text).map { String(text[$0]) }
}
let addresses = Set(candidates.compactMap(canonicalIPv6))
let cooldownNotice = text.contains("后可再次更换") || text.contains("暂不可再次更换")
let canRefreshNow = text.contains("现在可以再次更换") || text.contains("已可以再次更换")
let serviceError = ["请求过于频繁", "操作失败", "更换失败", "服务错误"].contains { text.contains($0) }
let countdownPattern = try! NSRegularExpression(pattern: "(\\d+)\\s*分\\s*(\\d+)\\s*秒后可再次更换")
let textRange = NSRange(text.startIndex..<text.endIndex, in: text)
let countdown = countdownPattern.firstMatch(in: text, range: textRange)
let minutes = countdown.flatMap { Range($0.range(at: 1), in: text).map { Int(text[$0]) ?? 0 } } ?? 0
let seconds = countdown.flatMap { Range($0.range(at: 2), in: text).map { Int(text[$0]) ?? 0 } } ?? 0
let remaining = max(0, minutes * 60 + seconds)
print("link_valid=\(linkValid)|ip_changed=\(ipChanged)|ipv6_address_count=\(addresses.count)|old_new_ipv6_distinct=\(addresses.count == 2)|cooldown_notice_present=\(cooldownNotice)|cooldown_seconds_remaining=\(remaining)|can_refresh_now_present=\(canRefreshNow)|service_error_notice_present=\(serviceError)|used_top_window_fallback=\(usedTopWindowFallback)")
