import Foundation

/// Employee log (docs/crew-links.md): the crew's no-login link and what the crew ticked, day by day. Mirrors
/// src/lib/crewLink.ts (crewLog) and CrewLinksPanel.tsx (crewUrl) so the iPad and the website show the same thing.
public enum CrewLinks {
    /// The crew page on the web app: `<server>/w?t=<token>`.
    public static func url(base: String, token: String) -> String {
        var b = base.trimmingCharacters(in: .whitespaces)
        if !b.hasPrefix("http") { b = "https://" + b }
        while b.hasSuffix("/") { b.removeLast() }
        return "\(b)/w?t=\(token)"
    }

    /// Run: anything past planned that isn't an issue (the crew's "Ran" = roughed, or further on).
    public static func isRan(_ s: InstallStatus) -> Bool { s != .planned && s != .issue }

    /// Placed devices that count (not optional, not deleted) and how many of them are run.
    public static func ranCount(_ markers: [Marker]) -> (ran: Int, total: Int) {
        let list = markers.filter { InstallProgress.markable(tentative: $0.tentative, deleted: $0.deleted) }
        return (list.filter { isRan(InstallProgress.status($0)) }.count, list.count)
    }

    public struct Entry: Hashable, Sendable {
        public let markerId: String
        public let label: String
        public let room: String
        public let by: String
        public let at: String
        public let checked: Bool
    }

    public struct Day: Hashable, Sendable {
        public let day: String
        public let entries: [Entry]
        public var checks: Int { entries.filter(\.checked).count }
    }

    /// What the crew ticked through the link (history entries noted "Employee log…"), newest day first, newest first
    /// within a day. `dayOf` turns an ISO time into a day key (the device's local date).
    public static func log(_ markers: [Marker], dayOf: (String) -> String) -> [Day] {
        var days: [String: [Entry]] = [:]
        for m in markers where m.deleted != true {
            for h in m.install?.history ?? [] where (h.note ?? "").hasPrefix("Employee log") {
                days[dayOf(h.at), default: []].append(Entry(markerId: m.id, label: m.label, room: m.room, by: h.by ?? "Crew", at: h.at, checked: h.status != .planned))
            }
        }
        return days.keys.sorted(by: >).map { Day(day: $0, entries: days[$0]!.sorted { $0.at > $1.at }) }
    }
}
