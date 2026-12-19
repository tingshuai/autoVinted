import Foundation
import Vision
import ImageIO

// The image and recognized text stay in memory. Only category booleans and
// exact-control counts are emitted; account identifiers are never returned.
let bytes = FileHandle.standardInput.readDataToEndOfFile()
guard let data = CGImageSourceCreateWithData(bytes as CFData, nil),
      let image = CGImageSourceCreateImageAtIndex(data, 0, nil) else { exit(2) }

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-GB", "en-US"]
if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
try VNImageRequestHandler(cgImage: image).perform([request])
let observations = request.results ?? []
let lines = observations.compactMap { $0.topCandidates(1).first?.string.lowercased() }
func containsAny(_ phrases: [String]) -> Bool {
    lines.contains { line in phrases.contains { line.contains($0) } }
}
let exactTryMatches = observations.compactMap { observation -> [String: Double]? in
    guard let candidate = observation.topCandidates(1).first,
          candidate.confidence >= 0.65 else { return nil }
    let normalized = candidate.string.lowercased()
        .replacingOccurrences(of: "[^a-z ]", with: "", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard normalized == "try another way" else { return nil }
    let box = observation.boundingBox
    return ["x": Double(box.midX), "y": Double(1 - box.midY)]
}
let recoveryEmailMatches = observations.compactMap { observation -> [String: Double]? in
    guard let candidate = observation.topCandidates(1).first,
          candidate.confidence >= 0.65 else { return nil }
    let normalized = candidate.string.lowercased()
        .replacingOccurrences(of: "[^a-z ]", with: " ", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard normalized.hasPrefix("confirm your recovery email") else { return nil }
    let box = observation.boundingBox
    return ["x": Double(box.midX), "y": Double(1 - box.midY)]
}
let tryAgainMatches = observations.compactMap { observation -> [String: Double]? in
    guard let candidate = observation.topCandidates(1).first,
          candidate.confidence >= 0.65 else { return nil }
    let normalized = candidate.string.lowercased()
        .replacingOccurrences(of: "[^a-z ]", with: "", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard normalized == "try again" else { return nil }
    let box = observation.boundingBox
    return ["x": Double(box.midX), "y": Double(1 - box.midY)]
}
let authenticatorMethodMatches = observations.compactMap { observation -> [String: Double]? in
    guard let candidate = observation.topCandidates(1).first,
          candidate.confidence >= 0.65 else { return nil }
    let normalized = candidate.string.lowercased()
        .replacingOccurrences(of: "[^a-z ]", with: "", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    let isMethod = ["authenticator", "authenticator app", "google authenticator",
                    "authentication app"].contains(normalized)
        || normalized.hasPrefix("use your authenticator app")
        || normalized.hasPrefix("use google authenticator")
        || normalized.hasPrefix("get a verification code from the google authenticator app")
        || normalized.hasPrefix("enter a code from your authenticator app")
    guard isMethod else { return nil }
    let box = observation.boundingBox
    return ["x": Double(box.midX), "y": Double(1 - box.midY)]
}
let notificationAllowMatches = observations.compactMap { observation -> [String: Double]? in
    guard let candidate = observation.topCandidates(1).first,
          candidate.confidence >= 0.65 else { return nil }
    let normalized = candidate.string.lowercased()
        .replacingOccurrences(of: "[^a-z ]", with: "", options: .regularExpression)
        .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard normalized == "allow" else { return nil }
    let box = observation.boundingBox
    return ["x": Double(box.midX), "y": Double(1 - box.midY)]
}

var result: [String: Any] = [
    "recognized_line_count": lines.count,
    "identity_verification_cue": containsAny([
        "verify it's you", "verify it’s you", "verify your identity",
        "confirm your recovery email", "verification code", "security check"
    ]),
    "captcha_visible": containsAny([
        "recaptcha", "i'm not a robot", "i am not a robot", "verify you're human",
        "verify you are human", "verify a human", "confirm you're not a robot",
        "slide right to secure your access", "slide right", "secure your access"
    ]),
    "try_another_way_visible": containsAny(["try another way"]),
    "account_chooser_visible": containsAny(["choose an account", "select an account", "use another account"]),
    "email_entry_visible": containsAny(["email or phone", "enter your email", "email address"]),
    "password_entry_visible": containsAny(["enter your password", "welcome back"]),
    // These are OAuth-consent-specific phrases. Generic strings such as
    // "Sign in with Google", the Vinted logo, "email address", or "continue
    // signing in" also appear on identity checks and must not classify them
    // as consent pages.
    "oauth_consent_visible": containsAny([
        "continue to vinted", "google will share", "allow vinted",
        "you'll share this info", "you’ll share this info"
    ]),
    "notification_permission_visible": containsAny([
        "would like to send you notifications", "send you notifications",
        "notifications may include alerts"
    ]),
    "notification_allow_exact_count": notificationAllowMatches.count,
    "generic_google_error_visible": containsAny([
        "something went wrong", "couldn't sign you in", "couldn’t sign you in",
        "this browser or app may not be secure", "try again later"
    ]),
    "google_something_went_wrong": containsAny(["something went wrong"]),
    "google_signin_rejected": containsAny(["couldn't sign you in", "couldn’t sign you in"]),
    "google_browser_rejected": containsAny(["this browser or app may not be secure"]),
    "google_retry_later": containsAny(["try again later"]),
    "recovery_email_option_visible": containsAny(["recovery email", "confirm your email"]),
    "recovery_phone_option_visible": containsAny(["recovery phone", "phone number", "text message"]),
    "device_confirmation_option_visible": containsAny(["check your phone", "google prompt", "use your device"]),
    "authenticator_option_visible": containsAny(["authenticator", "authentication app"]),
    "authenticator_option_exact_count": authenticatorMethodMatches.count,
    "try_another_way_exact_count": exactTryMatches.count,
    "recovery_email_option_exact_count": recoveryEmailMatches.count,
    "try_again_exact_count": tryAgainMatches.count
]
if exactTryMatches.count == 1 {
    result["try_another_way_position"] = exactTryMatches[0]
}
if recoveryEmailMatches.count == 1 {
    result["recovery_email_option_position"] = recoveryEmailMatches[0]
}
if tryAgainMatches.count == 1 {
    result["try_again_position"] = tryAgainMatches[0]
}
if authenticatorMethodMatches.count == 1 {
    result["authenticator_option_position"] = authenticatorMethodMatches[0]
}
if notificationAllowMatches.count == 1 {
    result["notification_allow_position"] = notificationAllowMatches[0]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
