import Foundation

/// LED loops: one cable feeds several spots of a zone. The first spot keeps the cable and its home run; each further spot
/// is "looped from" the one before it (`Marker.loopFrom`), carries no cable and no home run, and the plan draws a line
/// from spot to spot. Same rules on the website (src/lib/loops.ts).
public enum Loops {
    /// The pin `m` loops from, if it is live and on the same floor.
    public static func source(of m: Marker, in markers: [Marker]) -> Marker? {
        guard let id = m.loopFrom else { return nil }
        return markers.first { $0.id == id && $0.deleted != true && $0.sheetId == m.sheetId }
    }

    /// Lines on a floor: from each looped spot's source to the spot (relative 0–1 coordinates).
    public static func lines(_ markers: [Marker], sheetId: String) -> [(id: String, from: (x: Double, y: Double), to: (x: Double, y: Double))] {
        markers.compactMap { m in
            guard m.deleted != true, m.sheetId == sheetId, m.loopFrom != nil, let s = source(of: m, in: markers) else { return nil }
            return (m.id, (s.x, s.y), (m.x, m.y))
        }
    }

    /// True when `fromId` already loops (directly or through others) from `id`: looping `id` from it would make a circle.
    public static func wouldCircle(_ markers: [Marker], id: String, from fromId: String) -> Bool {
        let byId = Dictionary(markers.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var cur: String? = fromId
        var steps = 0
        while let c = cur, steps <= markers.count {
            if c == id { return true }
            cur = byId[c]?.loopFrom
            steps += 1
        }
        return false
    }

    /// Pins `m` can loop from: live pins on its floor, not itself and not one that loops from it.
    public static func choices(for m: Marker, in markers: [Marker]) -> [Marker] {
        markers.filter { $0.deleted != true && $0.id != m.id && $0.sheetId == m.sheetId && !wouldCircle(markers, id: m.id, from: $0.id) }
    }

    /// When pins are deleted, the spots looped from them stay on the loop: each loops from the nearest live pin up the
    /// chain, or, with none left, the first becomes the zone's first spot with the deleted pin's cables (the others loop
    /// from it). `cables` is nil when they don't change.
    public static func reloopAfterDelete(_ markers: [Marker], deleted: [String]) -> [(id: String, loopFrom: String?, cables: [String]?)] {
        let gone = Set(deleted)
        let byId = Dictionary(markers.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [(id: String, loopFrom: String?, cables: [String]?)] = []
        var newHead: [String: String] = [:]
        for m in markers {
            guard m.deleted != true, !gone.contains(m.id), let lf = m.loopFrom, gone.contains(lf) else { continue }
            var cur = byId[lf]
            var first = cur
            var steps = 0
            while let c = cur, gone.contains(c.id) || c.deleted == true, steps <= markers.count {
                first = c
                cur = c.loopFrom.flatMap { byId[$0] }
                steps += 1
            }
            if let c = cur, c.deleted != true, !gone.contains(c.id) {
                out.append((m.id, c.id, nil))
            } else if let f = first, let head = newHead[f.id] {
                out.append((m.id, head, nil))
            } else {
                if let f = first { newHead[f.id] = m.id }
                out.append((m.id, nil, first?.cables ?? []))
            }
        }
        return out
    }
}
