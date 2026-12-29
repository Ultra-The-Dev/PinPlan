import SwiftUI
import Observation
import PinPlanCore

enum Tool: Equatable {
    case select
    case place(String)          // device type id
    case led(String)            // LED device type id
    case stair
    case wire
    case closet(ClosetKind)
    case calibrate
    case measure

    var isDrawing: Bool {
        switch self {
        case .led, .stair, .wire, .calibrate, .measure: return true
        default: return false
        }
    }
}

enum Selection: Equatable, Hashable {
    case marker(String), run(String), closet(String)
}

/// Pending dialog after a drawing tool finishes.
enum PendingInput: Identifiable, Equatable {
    case calibrate([Double])
    case led([Double], typeId: String)
    case stair([Double])
    var id: String {
        switch self {
        case .calibrate: return "calibrate"
        case .led: return "led"
        case .stair: return "stair"
        }
    }
}

struct FocusRequest: Equatable {
    var sheetId: String
    var x: Double
    var y: Double
    var n: Int
}

/// State of one open project: the bundle, undo/redo, tools and selection.
@MainActor
@Observable
final class EditorModel {
    private(set) var bundle: ProjectBundle
    let app: AppModel

    var activeSheetId: String?
    private(set) var tool: Tool = .select
    var selection: Selection?
    /// Devices selected together for bulk edits (2+ ids).
    var multi: [String] = []
    /// "Select several" mode: taps on devices add/remove them.
    var multiMode = false
    /// Plan layers and filters (remembered per job, see EditorModel+Viewer).
    var filter = PlanFilter()
    /// View (read, tap for details) or Edit (place, draw, move). Technicians start in View.
    var viewerMode: PlanViewerMode = .edit
    var hiddenLayers: Set<Layer> {
        get { filter.hiddenLayers }
        set { filter.hiddenLayers = newValue }
    }
    var room = ""
    var showLabels: Bool {
        get { filter.showLabels }
        set { filter.showLabels = newValue }
    }
    /// Points of the run being drawn (relative coords).
    var draft: [Double] = []
    var draftMarkerId: String?
    var pending: PendingInput?
    /// Request to centre the plan on a point; n increments per request.
    var focus: FocusRequest?
    var fitRequest = 0
    /// A point to call out on the plan (pulsing ring), e.g. a dimension tapped in the plan reader.
    var highlight: FocusRequest?
    /// Pre-filled real length for the next scale calibration (from a printed dimension).
    var calibrationHint: String?
    /// Plan reader results, per sheet.
    var planDetails: [String: [PlanDetail]] = [:]
    var planExplanations: [String: APIClient.Explanation] = [:]
    var planQA: [String: [QAItem]] = [:]

    struct QAItem: Identifiable {
        let id = UUID()
        let question: String
        var answer: APIClient.Answer?
        var error: String?
    }
    /// Most recently used device types (for the quick dock), most recent first.
    var recentTypes: [String] = ["cam-indoor", "wap", "speaker", "tv"]
    var toast: String?
    /// The plan's "Add or manage plans" screen (import, rename, reorder, rotate, delete), shown over the plan.
    var showManagePlans = false

    private var past: [ProjectBundle] = []
    private var future: [ProjectBundle] = []
    /// The last placing or drawing tool, for Apple Pencil's double-tap / squeeze (`switchToLastTool`).
    @ObservationIgnored private var lastDrawingTool: Tool?

    init(bundle: ProjectBundle, app: AppModel) {
        self.bundle = bundle
        self.app = app
        app.openEditor = self
        activeSheetId = bundle.liveSheets.first?.id
        loadViewerPrefs()
        if let s = bundle.liveSheets.first { Task { await loadPlanDetails(for: s) } }
    }

    /// Reads the sheet's text (rooms, dimensions…) once, in the background. Used by the plan reader and to fill in rooms.
    func loadPlanDetails(for sheet: Sheet) async {
        guard planDetails[sheet.id] == nil else { return }
        let store = app.store
        let found = await Task.detached(priority: .utility) { PlanReader.classify(PlanTextExtractor.items(for: sheet, store: store)) }.value
        planDetails[sheet.id] = found
    }

    /// Switch tools (discarding any half-drawn run).
    func use(_ t: Tool) {
        if case .place(let id) = t { recentTypes.removeAll { $0 == id }; recentTypes.insert(id, at: 0); recentTypes = Array(recentTypes.prefix(8)) }
        // Picking a tool (palette, plan reader…) means editing.
        if t != .select && viewerMode == .view { viewerMode = .edit }
        guard t != tool else { return }
        if tool != .select { lastDrawingTool = tool }
        tool = t
        draft = []
        draftMarkerId = nil
        if t != .select { selection = nil }
    }

    func setActiveSheet(_ id: String) {
        activeSheetId = id
        selection = nil
        draft = []
        if let s = sheets.first(where: { $0.id == id }) { Task { await loadPlanDetails(for: s) } }
    }

    /// Another device changed this job: show its version. (Undo history no longer applies to it.)
    func replaceFromSync(_ b: ProjectBundle) {
        guard b != bundle else { return }
        bundle = b
        past.removeAll()
        future.removeAll()
        if case .marker(let id)? = selection, !b.liveMarkers.contains(where: { $0.id == id }) { selection = nil }
        if activeSheetId == nil || !sheets.contains(where: { $0.id == activeSheetId }) { activeSheetId = sheets.first?.id }
        multi = multi.filter { id in b.liveMarkers.contains { $0.id == id } }
    }

    /// A quote or invoice the server saved for this job (POST /api/app/documents): kept on this device right away,
    /// outside undo (sales documents are pull-only; the next sync brings the same row and its payments).
    func applyServerDocument(_ d: SalesDoc) {
        var b = bundle
        if let i = b.salesDocs.firstIndex(where: { $0.id == d.id }) { b.salesDocs[i] = d } else { b.salesDocs.append(d) }
        guard b != bundle else { return }
        bundle = b
        app.store.save(bundle)
    }

    var canUndo: Bool { !past.isEmpty }
    var canRedo: Bool { !future.isEmpty }
    var pricing: PricingSettings { app.pricing.applying(bundle.project.pricing) }
    var sheets: [Sheet] { bundle.liveSheets }
    var activeSheet: Sheet? { sheets.first { $0.id == activeSheetId } ?? sheets.first }
    var takeoff: Takeoff { TakeoffCalculator.compute(bundle) }

    // MARK: read-only jobs

    /// The job can't be changed on this device: the company's subscription lapsed, or a person on no team whose free
    /// trial ended (`CloudSync.canEdit`, like the web app). Viewing and exporting still work.
    var readOnly: Bool { !app.cloud.canEdit }
    /// Why, shown as an alert the first time a change is refused in this job (later attempts get a short toast).
    var readOnlyNotice: String?
    @ObservationIgnored private var toldReadOnly = false
    /// A change was refused in this turn of the run loop: the caller's own toast ("Added…", "Scale set") is dropped so
    /// it doesn't claim a change that never happened.
    @ObservationIgnored private var justRefused = false

    /// True (and says why) when changes are refused right now.
    func refuseIfReadOnly() -> Bool {
        guard readOnly else { return false }
        if !justRefused {
            justRefused = true
            Task { @MainActor in self.justRefused = false }
        }
        if toldReadOnly {
            say(Self.readOnlyToast)
        } else {
            toldReadOnly = true
            readOnlyNotice = app.cloud.editBlockedMessage ?? String(localized: "Jobs are read-only right now — you can still view and export everything.")
        }
        return true
    }

    /// Apply a change as one undoable step, then save. False when nothing changed (or the job is read-only).
    @discardableResult
    func edit(_ change: (inout ProjectBundle) -> Void) -> Bool {
        // Mutate a copy so the closure may freely read the model (e.g. `pricing`) without overlapping access to `bundle`.
        let before = bundle
        var next = bundle
        change(&next)
        guard next != before else { return false }
        // Only a real change is refused (a sheet closing with nothing edited says nothing).
        if refuseIfReadOnly() { return false }
        bundle = next
        past.append(before)
        if past.count > 100 { past.removeFirst() }
        future.removeAll()
        persist()
        return true
    }

    /// Apply a change without an undo step (e.g. estimate edits, status).
    func editSilently(_ change: (inout ProjectBundle) -> Void) {
        var next = bundle
        change(&next)
        // Only a real change is refused.
        if next != bundle, refuseIfReadOnly() { return }
        bundle = next
        persist()
    }

    func undo() {
        guard !past.isEmpty, !refuseIfReadOnly(), let prev = past.popLast() else { return }
        future.append(bundle)
        bundle = prev
        selection = nil
        persist()
        Haptics.undo()
    }

    func redo() {
        guard !future.isEmpty, !refuseIfReadOnly(), let next = future.popLast() else { return }
        past.append(bundle)
        bundle = next
        persist()
        Haptics.undo()
    }

    private func persist() {
        app.store.save(bundle)
        app.didSave(bundle)
        if activeSheetId == nil || !sheets.contains(where: { $0.id == activeSheetId }) { activeSheetId = sheets.first?.id }
    }

    static let readOnlyToast = String(localized: "Read-only — you can view and export, not change")

    func say(_ text: String) {
        if justRefused && text != Self.readOnlyToast { return }
        toast = text
        let current = text
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.5))
            if self.toast == current { self.toast = nil }
        }
    }

    // MARK: visibility

    func isVisible(_ m: Marker) -> Bool { filter.shows(m, category: app.type(m.deviceTypeId)?.category) }
    func isVisible(_ r: Run) -> Bool { filter.shows(r) }
    var closetsVisible: Bool { filter.showClosets && Catalog.closetKinds.contains { isVisible(kind: $0.id) } }
    /// Each closet kind is on its trade's layer (equipment closets: infrastructure; panels: panels; FACP: fire…).
    func isVisible(kind: ClosetKind) -> Bool { filter.shows(closetCategory: Catalog.closetInfo(kind).category) }

    // MARK: taps on the plan

    func tap(x: Double, y: Double, hitMarker: String?, hitCloset: String?) {
        guard let sheet = activeSheet, (0...1).contains(x), (0...1).contains(y) else { return }
        switch tool {
        case .select:
            selection = nil
        case .place(let typeId):
            guard let t = app.type(typeId) else { return }
            // No room typed in? Use the room name printed on the plan where the device lands.
            let r = room.isEmpty ? (PlanReader.room(atX: x, y: y, details: planDetails[sheet.id] ?? []) ?? "") : room
            let cat = app.catalog
            if edit({ $0.addMarker(type: t, sheetId: sheet.id, x: x, y: y, room: r, catalog: cat) }) {
                Haptics.tap()
            }
        case .closet(let kind):
            var newId = ""
            guard edit({ newId = $0.addCloset(kind: kind, sheetId: sheet.id, x: x, y: y).id }) else { return }
            use(.select)
            selection = .closet(newId)
        case .led:
            draft += [x, y]
        case .wire:
            if draft.isEmpty, let mid = hitMarker, let m = bundle.liveMarkers.first(where: { $0.id == mid }) {
                draft = [m.x, m.y]; draftMarkerId = m.id
            } else if !draft.isEmpty, let cid = hitCloset, let c = bundle.liveClosets.first(where: { $0.id == cid }) {
                draft += [c.x, c.y]
                finishWire(closetId: c.id)
            } else {
                draft += [x, y]
            }
        case .stair, .calibrate:
            draft += [x, y]
            if draft.count >= 4 {
                pending = (tool == .stair) ? .stair(draft) : .calibrate(draft)
                draft = []
            }
        case .measure:
            draft = draft.count >= 4 ? [x, y] : draft + [x, y]
            if draft.count == 4 {
                if let ft = Geometry.polylineFt(draft, sheet: sheet) { say(String(localized: "Distance \(Geometry.formatFeetInches(ft)) (\(ft.clean) ft)")) }
                else { say(String(localized: "Set the sheet scale to measure")) }
            }
        }
    }

    /// Finish button / double tap for LED and wire runs.
    func finishDraft() {
        guard draft.count >= 4 else { say(String(localized: "Tap at least two points")); return }
        switch tool {
        case .led(let typeId): pending = .led(draft, typeId: typeId); draft = []
        case .wire: finishWire(closetId: nil)
        default: break
        }
    }

    private func finishWire(closetId: String?) {
        guard let sheet = activeSheet else { return }
        let marker = bundle.liveMarkers.first { $0.id == draftMarkerId }
        let pts = draft
        edit { b in
            var newRun = Run(projectId: b.project.id, sheetId: sheet.id, kind: .wire, points: pts, wireType: marker?.cables.first ?? "Cat6",
                             markerId: marker?.id, closetId: closetId, tentative: marker?.tentative)
            if let cables = marker?.cables, cables.count > 1 { newRun.wireTypes = cables }
            let r = b.addRun(newRun)
            if let m = marker, let closetId, m.closetId != closetId {
                b.updateMarker(m.id, pricing: pricing) { $0.closetId = closetId }
            }
            _ = r
        }
        draft = []
        draftMarkerId = nil
        say(String(localized: "Wire run added"))
    }

    // MARK: multi-select

    /// True when the inspector should edit several devices at once.
    var isBulk: Bool {
        guard multi.count >= 2, case .marker(let id)? = selection else { return false }
        return multi.contains(id)
    }

    func isSelected(_ markerId: String) -> Bool { isBulk ? multi.contains(markerId) : selection == .marker(markerId) }

    /// A tap on a device: select it, or add/remove it while picking several.
    func tapMarker(_ id: String) {
        guard multiMode || isBulk else { multi = []; selection = .marker(id); return }
        var base: [String] = isBulk ? multi : []
        if !isBulk, case .marker(let m)? = selection { base = [m] }
        if let i = base.firstIndex(of: id) { base.remove(at: i) } else { base.append(id) }
        selectMany(base)
    }

    func selectMany(_ ids: [String]) {
        multi = ids.count >= 2 ? ids : []
        selection = ids.last.map { .marker($0) }
        if ids.isEmpty { multiMode = false }
    }

    func clearSelection() { selection = nil; multi = []; multiMode = false }

    /// Change several devices as one undo step (their home runs follow).
    func bulkEdit(_ ids: [String], _ change: @escaping (inout Marker) -> Void) {
        let p = pricing
        edit { b in for id in ids { b.updateMarker(id, pricing: p, change) } }
    }

    func bulkDelete(_ ids: [String]) {
        if edit({ b in for id in ids { b.deleteMarker(id) } }) { Haptics.remove() }
        clearSelection()
    }

    func homeRuns(for ids: [String]) -> Int {
        var n = 0
        let cat = app.catalog, p = pricing
        edit { b in for id in ids { n += b.autoHomeRuns(catalog: cat, pricing: p, markerId: id) } }
        return n
    }

    // MARK: actions

    func focusOn(_ s: Selection) {
        var target: (String, Double, Double)?
        switch s {
        case .marker(let id): if let m = bundle.liveMarkers.first(where: { $0.id == id }) { target = (m.sheetId, m.x, m.y) }
        case .closet(let id): if let c = bundle.liveClosets.first(where: { $0.id == id }) { target = (c.sheetId, c.x, c.y) }
        case .run(let id): if let r = bundle.liveRuns.first(where: { $0.id == id }), r.points.count >= 2 { target = (r.sheetId, r.points[0], r.points[1]) }
        }
        guard let target else { return }
        use(.select)
        activeSheetId = target.0
        selection = s
        focus = FocusRequest(sheetId: target.0, x: target.1, y: target.2, n: (focus?.n ?? 0) + 1)
    }

    /// Jump to a point on a sheet and pulse a ring there.
    func focusOnPoint(sheetId: String, x: Double, y: Double) {
        use(.select)
        selection = nil
        activeSheetId = sheetId
        let n = (focus?.n ?? 0) + 1
        focus = FocusRequest(sheetId: sheetId, x: x, y: y, n: n)
        highlight = FocusRequest(sheetId: sheetId, x: x, y: y, n: n)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(4))
            if self.highlight?.n == n { self.highlight = nil }
        }
    }

    /// Start a scale line with the real length taken from a printed dimension.
    func calibrate(from dimension: String) {
        calibrationHint = dimension
        use(.calibrate)
        say(String(localized: "Draw a line over the \(dimension) dimension"))
    }

    func deleteSelection() {
        guard let s = selection else { return }
        let removed = edit { b in
            switch s {
            case .marker(let id): b.deleteMarker(id)
            case .run(let id): b.deleteRun(id)
            case .closet(let id): b.deleteCloset(id)
            }
        }
        if removed { Haptics.remove() }
        selection = nil
    }

    /// Apple Pencil double-tap / squeeze: back to select from a placing or drawing tool, or from select to the last
    /// one used (like switching to the eraser and back in a drawing app). Edit mode only.
    func switchToLastTool() {
        guard viewerMode == .edit else { return }
        if tool != .select {
            use(.select)
        } else if let t = lastDrawingTool {
            use(t)
        } else {
            return
        }
        Haptics.select()
    }

    /// Arrow keys on a hardware keyboard: move the selected device or closet by `dx`/`dy` screen points at the
    /// current `zoom` (one undo step per press).
    func nudgeSelection(dx: Double, dy: Double, zoom: Double) {
        guard viewerMode == .edit, let s = selection, let sheet = activeSheet else { return }
        let o = PlanNudge.offset(dx: dx, dy: dy, zoom: zoom, sheet: sheet.planSize)
        let pr = self.pricing
        switch s {
        case .marker(let id):
            guard let m = bundle.liveMarkers.first(where: { $0.id == id }) else { return }
            let p = PlanNudge.moved(PlanPoint(x: m.x, y: m.y), by: o)
            edit { $0.updateMarker(id, pricing: pr) { $0.x = p.x; $0.y = p.y } }
        case .closet(let id):
            guard let c = bundle.liveClosets.first(where: { $0.id == id }) else { return }
            let p = PlanNudge.moved(PlanPoint(x: c.x, y: c.y), by: o)
            edit { $0.updateCloset(id, pricing: pr) { $0.x = p.x; $0.y = p.y } }
        case .run:
            return
        }
    }

    func autoHomeRuns(sheetOnly: Bool) {
        var n = 0
        let cat = app.catalog
        let sid = sheetOnly ? activeSheet?.id : nil
        edit { n = $0.autoHomeRuns(catalog: cat, pricing: pricing, sheetId: sid) }
        say(n > 0 ? String(localized: "Drew \(n) home runs") : (bundle.liveClosets.isEmpty ? String(localized: "Place an equipment closet first") : String(localized: "No wired devices here")))
    }

    func nextZone(on sheetId: String) -> String {
        let zs = bundle.liveRuns.filter { $0.sheetId == sheetId && $0.kind != .wire }.compactMap { Int($0.zone ?? "") }
        return String((zs.max() ?? 0) + 1)
    }
}
