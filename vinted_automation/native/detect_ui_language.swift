import Foundation
import NaturalLanguage
let data = FileHandle.standardInput.readDataToEndOfFile()
guard let text = String(data: data, encoding: .utf8), text.count >= 60 else {
    print("{\"language\":\"unknown\"}")
    exit(0)
}
let recognizer = NLLanguageRecognizer()
recognizer.processString(text)
let hypotheses = recognizer.languageHypotheses(withMaximum: 1)
if let best = hypotheses.max(by: { $0.value < $1.value }), best.value >= 0.90 {
    let result: [String: Any] = ["language": best.key.rawValue, "confidence": best.value]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
} else {
    print("{\"language\":\"unknown\"}")
}
