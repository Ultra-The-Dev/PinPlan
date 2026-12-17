import Foundation

/// "By category" above the grand total on client proposals: the category each line is summed under. Same rules as
/// src/lib/categorySummary.ts (estimateLineCategory, categoryFromText); the client page does the summing.
public enum CategorySummary {
    /// The words before a colon ("Ring cameras (labor): Install" → "Ring cameras"), labor / install suffixes dropped.
    public static func categoryFromText(_ description: String) -> String? {
        guard let i = description.firstIndex(of: ":") else { return nil }
        let n = description.distance(from: description.startIndex, to: i)
        guard n > 0, n <= 60 else { return nil }
        var head = String(description[..<i])
        for pattern in [#"\s*[(\[]\s*(labor|labour|install(ation)?)\s*[)\]]\s*$"#, #"\s*[—–-]\s*(labor|labour|install(ation)?)\s*$"#] {
            if let r = head.range(of: pattern, options: [.regularExpression, .caseInsensitive]) { head.removeSubrange(r) }
        }
        head = head.trimmingCharacters(in: .whitespaces)
        return head.count >= 2 ? head : nil
    }

    /// Cameras and what records or shows them: "Surveillance", apart from the alarm (isSurveillanceDevice on the web).
    public static func isSurveillance(_ d: DeviceType) -> Bool {
        if ["cam-indoor", "cam-outdoor", "vs"].contains(d.id) { return true }
        guard [.security, .network, .video].contains(d.category) else { return false }
        let words = #"\b(cameras?|cams?|nvr|dvr|ptz|cctv|surveillance|video doorbells?|doorbell cam(era)?s?)\b"#
        return [d.name, d.abbrev].contains { $0.range(of: words, options: [.regularExpression, .caseInsensitive]) != nil }
    }

    public static func lineCategory(_ l: ComputedLine, catalog: [DeviceType]) -> String {
        if l.group == .wire || l.key.hasPrefix("labor:wire:") || l.key.hasPrefix("optlabor:wire:") { return "Pre-wire & cabling" }
        if l.group == .infrastructure { return "Infrastructure" }
        let type = l.deviceTypeId.flatMap { id in catalog.first { $0.id == id } }
        if let type, isSurveillance(type) { return "Surveillance" }
        let cat = type?.category ?? (l.group == .lighting ? .lighting : nil)
        if let cat, let name = Catalog.categories.first(where: { $0.id == cat })?.name { return name }
        if l.group == .labor { return "Labor" }
        if let c = categoryFromText(l.description) { return c }
        let has = { (p: String) in l.description.range(of: p, options: [.regularExpression, .caseInsensitive]) != nil }
        if has(#"\bpre-?\s?wir(e|ed|ing)\b"#) { return "Pre-wire & cabling" }
        return l.labor || has(#"\blabou?r\b"#) ? "Labor" : "Additional items"
    }
}
