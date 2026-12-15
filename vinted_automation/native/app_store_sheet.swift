import Foundation
import Vision
import ImageIO

let bytes = FileHandle.standardInput.readDataToEndOfFile()
guard let data = CGImageSourceCreateWithData(bytes as CFData, nil),
      let image = CGImageSourceCreateImageAtIndex(data, 0, nil) else { exit(2) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
try VNImageRequestHandler(cgImage: image).perform([request])
let observations = request.results ?? []
let strings = observations.compactMap { $0.topCandidates(1).first?.string.lowercased() }
let rawCatalog = CommandLine.arguments.count > 1 ? (try? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) : nil
let parsedCatalog = rawCatalog.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
let catalogKeys = parsedCatalog?["keys"] as? [String] ?? []
let catalogLocales = parsedCatalog?["locales"] as? [String: [String]] ?? [:]
let catalogVariants = parsedCatalog?["variants"] as? [String: [String: [String]]] ?? [:]
func candidates(_ key: String) -> Set<String> {
    guard let index = catalogKeys.firstIndex(of: key) else { return [] }
    let primary = catalogLocales.values.compactMap { index < $0.count ? $0[index].lowercased() : nil }
    let variants = catalogVariants.values.flatMap { $0[key] ?? [] }.map { $0.lowercased() }
    return Set(primary + variants)
}
let wirelessTerms = candidates("wireless_data").union(["wireless data", "无线数据"])
let wirelessChoices = candidates("wifi_mobile").union(["wlan & mobile", "无线局域网与移动数据"])
if strings.contains(where: { text in wirelessTerms.contains(where: { text.contains($0) }) }),
   strings.contains(where: { $0.contains("vinted") }),
   let choice = observations.first(where: {
       guard let s = $0.topCandidates(1).first?.string.lowercased() else { return false }
       return wirelessChoices.contains(where: { s.contains($0) })
   }) {
    let box = choice.boundingBox
    let result: [String: Any] = ["state": "wireless_permission", "x": box.midX, "y": 1 - box.midY]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    exit(0)
}
let isStore = strings.contains(where: { $0.contains("app store") })
let isAccount = strings.contains(where: { $0.contains("laozanm311@163.com") })
let alwaysRequireLabels = candidates("always_require").union(["always require"])
if isStore && isAccount {
    let choices = observations.filter {
        guard let text = $0.topCandidates(1).first?.string.lowercased()
            .trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return alwaysRequireLabels.contains(text)
    }
    if choices.count == 1, let choice = choices.first {
        let box = choice.boundingBox
        let result: [String: Any] = ["state": "always_require", "x": box.midX, "y": 1 - box.midY]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
        exit(0)
    }
}
// EU official-language candidates are deliberately restricted to exact button
// labels; actual App Store wording and Vision support still require validation.
let installLabels: Set<String> = candidates("install").union([
    "install", "安装", "installer", "installieren", "installa", "instalar",
    "installeren", "instalovat", "instaluj", "instalovať", "instaliraj",
    "namesti", "asennus", "asenna", "installera", "installer", "εγκατάσταση",
    "инсталиране", "инсталирай", "telepítés", "telepít", "instalare",
    "įdiegti", "instalēt", "installi", "installați", "suiteáil",
    "instalirajte", "namestitev"
])
// Never treat a password prompt as an install confirmation.
let passwordTerms = Array(candidates("password")) + ["password", "密码", "mot de passe", "passwort", "contraseña",
    "senha", "hasło", "heslo", "parola", "wachtwoord", "salasana", "lösenord",
    "adgangskode", "κωδικός", "парола", "jelszó", "slaptažodis", "parole",
    "geslo", "lozinka", "focal faire", "parola"]
let signInTerms = candidates("apple_sign_in").union(["sign in", "登录", "登入"])
if isStore && isAccount && strings.contains(where: { text in signInTerms.contains(where: { text.contains($0) }) }),
   let field = observations.first(where: {
       guard let s = $0.topCandidates(1).first?.string.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
       return passwordTerms.contains(s)
   }) {
    let box = field.boundingBox
    let result: [String: Any] = ["state": "authorized_password", "x": box.midX, "y": 1 - box.midY]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    exit(0)
}
guard isStore, strings.contains(where: { $0.contains("vinted") }),
      !strings.contains(where: { text in passwordTerms.contains(where: { text.contains($0) }) }),
      let button = observations.first(where: {
          guard let s = $0.topCandidates(1).first?.string.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
          return installLabels.contains(s) && $0.boundingBox.midY < 0.25
      }) else {
    let hint: [String: Any] = ["state": "unknown", "vinted_visible": strings.contains(where: { $0.contains("vinted") }),
                               "store_visible": isStore, "known_account_visible": isAccount]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: hint))
    exit(0)
}
let box = button.boundingBox
let result: [String: Any] = ["state": "install", "x": box.midX, "y": 1 - box.midY]
let json = try JSONSerialization.data(withJSONObject: result)
FileHandle.standardOutput.write(json)
