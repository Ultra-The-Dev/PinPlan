import Foundation

/// The company's usual deposit and quote validity, kept in the office's invoicing settings (`document_settings.config`,
/// the same JSON the web's Settings › Quotes & invoices edits: `depositPct`, `quoteValidDays`, `updatedAt`).
/// A new client link starts from these; the send screen can change them for one client.
public struct QuoteDefaults: Equatable, Sendable {
    /// Percent of the total due on approval; 0 = no deposit.
    public var depositPct: Double
    /// Days the quote stays open; 0 = no expiry.
    public var validDays: Int
    /// The quote's change-order disclaimer as the company wrote it ("" = none); nil = not set, the client page's default.
    public var changeTerms: String? = nil
    /// Ask the client how they'll pay when they approve (default on).
    public var askPaymentMethod = true

    /// The web's built-in defaults (src/lib/documents.ts DEFAULT_DOC_SETTINGS).
    public static let builtIn = QuoteDefaults(depositPct: 50, validDays: 30)

    public init(depositPct: Double, validDays: Int) {
        self.depositPct = Self.clampPct(depositPct)
        self.validDays = max(0, validDays)
    }

    /// From the company's config; missing or odd values fall back to the built-in defaults, as on the web.
    public init(config: [String: Any]?) {
        let c = config ?? [:]
        let dep = (c["depositPct"] as? NSNumber)?.doubleValue
        let days = (c["quoteValidDays"] as? NSNumber)?.doubleValue
        self.init(depositPct: dep.flatMap { $0.isFinite ? $0 : nil } ?? Self.builtIn.depositPct,
                  validDays: days.flatMap { $0.isFinite ? Int($0.rounded()) : nil } ?? Self.builtIn.validDays)
        changeTerms = c["changeTerms"] as? String
        askPaymentMethod = (c["askPaymentMethod"] as? Bool) != false
    }

    /// The config with these two values changed and a new `updatedAt`, so every device and the web take it as the newest
    /// copy. Everything else the web keeps there (numbering, terms, taxes…) is left as it was.
    public func merged(into config: [String: Any]?, now: String) -> [String: Any] {
        var c = config ?? [:]
        c["depositPct"] = depositPct
        c["quoteValidDays"] = validDays
        c["updatedAt"] = now
        return c
    }

    /// As typed in a field: "10", "12.5", or "" for none.
    public var depositText: String {
        depositPct <= 0 ? "" : depositPct == depositPct.rounded() ? String(Int(depositPct)) : String(depositPct)
    }

    public var validText: String { validDays > 0 ? String(validDays) : "" }

    static func clampPct(_ v: Double) -> Double { v.isFinite ? min(100, max(0, v)) : 0 }
}
