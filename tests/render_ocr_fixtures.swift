import AppKit
import Foundation
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let dest = URL(fileURLWithPath: CommandLine.arguments[2])
let data = try Data(contentsOf: source)
let catalog = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let locales = catalog["locales"] as! [String: [String]]
let keys = catalog["keys"] as! [String]
try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
func render(_ name: String, _ lines: [(String, CGFloat)]) throws {
    let image = NSImage(size: NSSize(width: 1200, height: 1200))
    image.lockFocus()
    NSColor.white.setFill()
    NSBezierPath(rect: NSRect(x: 0, y: 0, width: 1200, height: 1200)).fill()
    let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 38), .foregroundColor: NSColor.black]
    for (text, y) in lines { (text as NSString).draw(at: NSPoint(x: 60, y: y), withAttributes: attrs) }
    image.unlockFocus()
    guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
          let png = bitmap.representation(using: .png, properties: [:]) else { exit(2) }
    try png.write(to: dest.appendingPathComponent(name + ".png"))
}
for (locale, terms) in locales {
    func label(_ key: String) -> String { terms[keys.firstIndex(of: key)!] }
    try render(locale, [("App Store", 1050), ("Vinted", 950), (label("install"), 130)])
    try render(locale + "-wireless", [("Vinted", 1050), (label("wireless_data"), 900), (label("wifi_mobile"), 300)])
    try render(locale + "-password", [("App Store", 1050), (label("apple_sign_in"), 900), ("test@example.invalid", 780), (label("password"), 600)])
}
