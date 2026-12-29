import Foundation

/// Editing operations on a project. All mutate the bundle in place; the app snapshots the bundle for undo/redo.
public extension ProjectBundle {
    private mutating func touchProject() { project.updatedAt = isoNow() }

    /// Default home-run closet for a new device, from where the job's own pins run: devices of the same type on this
    /// floor, then on the job; then the same category (lighting, security…) on this floor, then on the job; then the
    /// job's main closet (where most devices run). With nothing placed yet: an equipment closet (this floor first), else
    /// any closet (this floor first). `catalog` gives the categories (the built-in list when not given). Same rules on
    /// the website (src/lib/closetDefault.ts).
    func defaultCloset(for sheetId: String, typeId: String? = nil, catalog: [DeviceType]? = nil) -> Closet? {
        let c = liveClosets
        let pins = liveMarkers
        func mostUsed(_ ms: [Marker]) -> Closet? {
            var order: [String] = []
            var n: [String: Int] = [:]
            for m in ms { guard let id = m.closetId else { continue }; if n[id] == nil { order.append(id) }; n[id, default: 0] += 1 }
            var best: Closet?
            var bestN = 0
            for id in order { if let k = n[id], k > bestN, let cl = c.first(where: { $0.id == id }) { best = cl; bestN = k } }
            return best
        }
        let same = typeId.map { t in pins.filter { $0.deviceTypeId == t } } ?? []
        var categories: [String: Category] = [:]
        if typeId != nil { for t in catalog ?? Catalog.seed() { categories[t.id] = t.category } }
        let cat = typeId.flatMap { categories[$0] }
        let kin = cat.map { k in pins.filter { categories[$0.deviceTypeId] == k } } ?? []
        let tiers: [[Marker]] = [same.filter { $0.sheetId == sheetId }, same, kin.filter { $0.sheetId == sheetId }, kin, pins]
        for ms in tiers { if let hit = mostUsed(ms) { return hit } }
        if let eq = c.first(where: { $0.kind == .equipment && $0.sheetId == sheetId }) { return eq }
        if let eq = c.first(where: { $0.kind == .equipment }) { return eq }
        return c.first { $0.sheetId == sheetId } ?? c.first
    }

    @discardableResult
    /// `count`: a count pin ("Add by count") standing for that many devices (2…9999); nil or 1 is a normal pin.
    mutating func addMarker(type: DeviceType, sheetId: String, x: Double, y: Double, room: String = "", tentative: Bool = false, count: Int? = nil, catalog: [DeviceType]? = nil) -> Marker {
        var m = Marker(projectId: project.id, sheetId: sheetId, deviceTypeId: type.id, x: clamp01(x), y: clamp01(y),
                       label: Labels.next(abbrev: type.abbrev, sheetId: sheetId, sheets: liveSheets, markers: liveMarkers),
                       room: room.trimmingCharacters(in: .whitespaces), mount: type.defaultMount, wireType: type.defaultWire,
                       closetId: defaultCloset(for: sheetId, typeId: type.id, catalog: catalog)?.id, tentative: tentative)
        m.setCables(type.defaultCables)
        m.count = Marker.normalizeCount(count)
        markers.append(m)
        touchProject()
        return m
    }

    mutating func updateMarker(_ id: String, pricing: PricingSettings, _ change: (inout Marker) -> Void) {
        guard let i = markers.firstIndex(where: { $0.id == id }) else { return }
        change(&markers[i])
        markers[i].x = clamp01(markers[i].x); markers[i].y = clamp01(markers[i].y)
        markers[i].count = Marker.normalizeCount(markers[i].count)
        markers[i].updatedAt = isoNow()
        // Keep an attached home-run line in sync.
        if let ri = runs.firstIndex(where: { $0.kind == .wire && $0.markerId == id && $0.deleted != true }) {
            // No closet, or no cable any more (a looped spot): the line goes.
            if !markers[i].cables.isEmpty, let c = liveClosets.first(where: { $0.id == markers[i].closetId }) {
                runs[ri] = homeRun(for: markers[i], closet: c, existing: runs[ri], pricing: pricing)
            } else {
                runs[ri].deleted = true
            }
        }
        touchProject()
    }

    @discardableResult
    mutating func addRun(_ run: Run) -> Run {
        var r = run
        if r.kind != .stair, let s = sheets.first(where: { $0.id == r.sheetId }) { r.measuredFt = Geometry.polylineFt(r.points, sheet: s) }
        runs.append(r)
        touchProject()
        return r
    }

    mutating func updateRun(_ id: String, _ change: (inout Run) -> Void) {
        guard let i = runs.firstIndex(where: { $0.id == id }) else { return }
        let before = runs[i].points
        change(&runs[i])
        if runs[i].points != before, runs[i].kind != .stair, let s = sheets.first(where: { $0.id == runs[i].sheetId }) {
            runs[i].measuredFt = Geometry.polylineFt(runs[i].points, sheet: s)
        }
        runs[i].updatedAt = isoNow()
        touchProject()
    }

    @discardableResult
    mutating func addCloset(kind: ClosetKind, sheetId: String, x: Double, y: Double) -> Closet {
        let base = Catalog.closetInfo(kind).name
        let n = liveClosets.filter { $0.kind == kind }.count
        let c = Closet(projectId: project.id, sheetId: sheetId, kind: kind, x: clamp01(x), y: clamp01(y), name: n > 0 ? "\(base) \(n + 1)" : base)
        closets.append(c)
        touchProject()
        return c
    }

    mutating func updateCloset(_ id: String, pricing: PricingSettings, _ change: (inout Closet) -> Void) {
        guard let i = closets.firstIndex(where: { $0.id == id }) else { return }
        change(&closets[i])
        closets[i].updatedAt = isoNow()
        for ri in runs.indices where runs[ri].kind == .wire && runs[ri].closetId == id && runs[ri].deleted != true {
            if let m = liveMarkers.first(where: { $0.id == runs[ri].markerId }) { runs[ri] = homeRun(for: m, closet: closets[i], existing: runs[ri], pricing: pricing) }
        }
        touchProject()
    }

    /// Soft-delete a marker (and its home run), run, or closet (its runs are removed, devices unassigned).
    mutating func deleteMarker(_ id: String) {
        let relink = Loops.reloopAfterDelete(markers, deleted: [id])
        if let i = markers.firstIndex(where: { $0.id == id }) { markers[i].deleted = true }
        for i in runs.indices where runs[i].markerId == id { runs[i].deleted = true }
        // Spots looped from it stay on the loop: they loop from the pin before it, or the first one takes its cable.
        for fix in relink {
            guard let i = markers.firstIndex(where: { $0.id == fix.id }) else { continue }
            markers[i].loopFrom = fix.loopFrom
            if let c = fix.cables { markers[i].setCables(c) }
            markers[i].updatedAt = isoNow()
        }
        touchProject()
    }

    /// Loop a pin from another (it loses its own cable and home run) or end its loop (nil: its type's default cables
    /// come back). Same as the website's loopPatch.
    mutating func setLoopFrom(_ id: String, from source: String?, type: DeviceType?, pricing: PricingSettings) {
        updateMarker(id, pricing: pricing) { m in
            m.loopFrom = source
            m.setCables(source == nil ? (type?.defaultCables ?? []) : [])
        }
    }
    mutating func deleteRun(_ id: String) {
        if let i = runs.firstIndex(where: { $0.id == id }) { runs[i].deleted = true }
        touchProject()
    }
    mutating func deleteCloset(_ id: String) {
        if let i = closets.firstIndex(where: { $0.id == id }) { closets[i].deleted = true }
        for i in runs.indices where runs[i].closetId == id { runs[i].deleted = true }
        for i in markers.indices where markers[i].closetId == id { markers[i].closetId = nil }
        touchProject()
    }

    /// Set a sheet's scale and re-measure its runs (and re-estimate its home runs).
    mutating func setScale(sheetId: String, pxPerFt: Double, label: String?, pricing: PricingSettings) {
        guard let si = sheets.firstIndex(where: { $0.id == sheetId }) else { return }
        sheets[si].pxPerFt = pxPerFt
        sheets[si].scaleLabel = label
        sheets[si].updatedAt = isoNow()
        for i in runs.indices where runs[i].sheetId == sheetId && runs[i].kind != .stair && runs[i].deleted != true {
            if runs[i].kind == .wire, let m = liveMarkers.first(where: { $0.id == runs[i].markerId }),
               let c = liveClosets.first(where: { $0.id == runs[i].closetId }) {
                runs[i].measuredFt = Geometry.estimateHomeRunFt(marker: m, closet: c, sheets: liveSheets, pricing: pricing)
            } else {
                runs[i].measuredFt = Geometry.polylineFt(runs[i].points, sheet: sheets[si])
            }
        }
        touchProject()
    }

    /// Draw (or redraw) home runs for every wired device (optionally one sheet / one device).
    /// Devices without a closet are assigned the default closet. Returns the number of runs drawn.
    @discardableResult
    mutating func autoHomeRuns(catalog: [DeviceType], pricing: PricingSettings, sheetId: String? = nil, markerId: String? = nil) -> Int {
        var n = 0
        for i in markers.indices where markers[i].deleted != true {
            let m = markers[i]
            if let sheetId, m.sheetId != sheetId { continue }
            if let markerId, m.id != markerId { continue }
            if m.cables.isEmpty || catalog.first(where: { $0.id == m.deviceTypeId })?.kind == .led { continue }
            var closet = liveClosets.first { $0.id == m.closetId }
            if closet == nil {
                closet = defaultCloset(for: m.sheetId, typeId: m.deviceTypeId, catalog: catalog)
                guard let c = closet else { continue }
                markers[i].closetId = c.id
            }
            let existingIdx = runs.firstIndex { $0.kind == .wire && $0.markerId == m.id && $0.deleted != true }
            let run = homeRun(for: markers[i], closet: closet!, existing: existingIdx.map { runs[$0] }, pricing: pricing)
            if let existingIdx { runs[existingIdx] = run } else { runs.append(run) }
            n += 1
        }
        if n > 0 { touchProject() }
        return n
    }

    func homeRun(for m: Marker, closet: Closet, existing: Run?, pricing: PricingSettings) -> Run {
        var r = existing ?? Run(projectId: m.projectId, sheetId: m.sheetId, kind: .wire, points: [])
        r.sheetId = m.sheetId
        r.points = Geometry.homeRunPoints(marker: m, closet: closet)
        r.markerId = m.id
        r.closetId = closet.id
        let cables = m.cables
        r.wireType = cables.first ?? m.wireType
        r.wireTypes = cables.count > 1 ? cables : nil
        r.tentative = m.tentative
        r.measuredFt = Geometry.estimateHomeRunFt(marker: m, closet: closet, sheets: liveSheets, pricing: pricing)
        r.deleted = nil
        r.updatedAt = isoNow()
        return r
    }

    /// Swap in a 90°-clockwise-rotated image and rotate everything drawn on the sheet with it.
    mutating func rotateSheetClockwise(_ sheetId: String, newImageId: String, width: Double, height: Double) {
        guard let si = sheets.firstIndex(where: { $0.id == sheetId }) else { return }
        sheets[si].imageId = newImageId
        sheets[si].width = width
        sheets[si].height = height
        sheets[si].imageUrl = nil
        sheets[si].sourceRotation = ((sheets[si].sourceRotation ?? 0) + 1) % 4
        func rot(_ x: Double, _ y: Double) -> (Double, Double) { (1 - y, x) }
        for i in markers.indices where markers[i].sheetId == sheetId { (markers[i].x, markers[i].y) = rot(markers[i].x, markers[i].y) }
        for i in closets.indices where closets[i].sheetId == sheetId { (closets[i].x, closets[i].y) = rot(closets[i].x, closets[i].y) }
        for i in runs.indices where runs[i].sheetId == sheetId {
            var p: [Double] = []
            var k = 0
            while k + 1 < runs[i].points.count { let (x, y) = rot(runs[i].points[k], runs[i].points[k + 1]); p += [x, y]; k += 2 }
            runs[i].points = p
        }
        touchProject()
    }

    /// Estimate override helpers.
    /// Edits the row the estimate uses for the key (the newest: EstimateBuilder.latestOverrides). A new override gets the
    /// id "<project>:<key>", the same on every device and in the web app, so two devices overriding one line write one row.
    mutating func upsertEstimateLine(key: String, _ change: (inout EstimateLine) -> Void) {
        let current: EstimateLine? = EstimateBuilder.latestOverrides(estimateLines)[key]
        if let cur = current, let i = estimateLines.firstIndex(where: { $0.id == cur.id && $0.deleted != true }) {
            change(&estimateLines[i]); estimateLines[i].updatedAt = isoNow()
        } else {
            var l = EstimateLine(id: "\(project.id):\(key)", projectId: project.id, key: key)
            change(&l)
            // A reset override (deleted) with that id comes back as this one.
            if let i = estimateLines.firstIndex(where: { $0.id == l.id }) { estimateLines[i] = l } else { estimateLines.append(l) }
        }
        touchProject()
    }
    mutating func resetEstimateLine(key: String) {
        // A line taxed or untaxed by hand keeps that choice; only its typed values go (same as the web app's reset).
        let keepTax: Bool? = EstimateBuilder.latestOverrides(estimateLines)[key]?.taxable
        for i in estimateLines.indices where estimateLines[i].key == key { estimateLines[i].deleted = true }
        if let keepTax { upsertEstimateLine(key: key) { $0.taxable = keepTax } }
        touchProject()
    }
}

@inline(__always) func clamp01(_ v: Double) -> Double { min(1, max(0, v)) }
