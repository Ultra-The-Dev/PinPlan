import SwiftUI
import PinPlanCore

/// Office: the job's employee log links (docs/crew-links.md), as on the website's Install progress. Make a link for
/// the crew and text it, see when it was opened, stop it; and what the crew ticked, day by day. The crew opens the
/// link on the web app (/w): no app, no login, no prices. Ticks land on the devices' install progress, so the plan's
/// Progress layer shows them too.
struct CrewLinksSection: View {
    @Environment(AppModel.self) private var app
    let model: EditorModel
    @State private var rows: [CloudSync.CrewLinkRow]?
    @State private var label = ""
    @State private var busy = false
    @State private var stopping: CloudSync.CrewLinkRow?

    private var serverReady: Bool { !app.settings.serverURL.trimmingCharacters(in: .whitespaces).isEmpty }
    private func link(_ id: String) -> URL? { URL(string: CrewLinks.url(base: app.settings.serverURL, token: id)) }

    var body: some View {
        let markers = model.bundle.liveMarkers
        let count = CrewLinks.ranCount(markers)
        let log = CrewLinks.log(markers, dayOf: Self.localDay)
        let byId = Dictionary(markers.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        Section {
            if !app.cloud.signedIn || !serverReady {
                Text("Sign in to cloud sync to send employee log links.").foregroundStyle(.secondary)
                if !app.cloud.signedIn { NavigationLink("Set up cloud sync") { CloudSyncView() } }
                if !serverReady { NavigationLink("Set the Northpin server") { ServerSetupView() } }
            } else {
                HStack {
                    TextField("Who it's for (optional)", text: $label)
                    Button {
                        Task { await create() }
                    } label: { Label("New link", systemImage: "square.and.arrow.up") }
                        .disabled(busy)
                }
                ForEach(rows ?? []) { r in linkRow(r) }
            }
        } header: {
            HStack {
                Text("Employee log")
                Spacer()
                Text("\(count.ran) of \(count.total) run")
            }
            .textCase(nil)
        } footer: {
            Text("Send the crew a link: they see the plan and each device's cable (no prices) and tick what they've run. Every tick is saved with their name and the time.")
        }
        .task(id: model.bundle.project.id) { await load() }
        .confirmationDialog("Stop this link? The crew won't be able to open it any more.", isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }), titleVisibility: .visible) {
            Button("Stop", role: .destructive) {
                if let r = stopping { Task { await stop(r) } }
            }
        }

        Section(sentence: String(localized: "What the crew checked")) {
            if log.isEmpty { Text("Nothing checked yet.").foregroundStyle(.secondary) }
            ForEach(log.prefix(30), id: \.day) { d in
                DisclosureGroup {
                    ForEach(Array(d.entries.enumerated()), id: \.offset) { _, e in
                        HStack(alignment: .firstTextBaseline) {
                            Text(Self.time(e.at)).monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 56, alignment: .leading)
                            Text(verbatim: Self.entryText(e, room: byId[e.markerId]?.room ?? e.room))
                            Spacer()
                            if e.checked { Text(verbatim: e.by).foregroundStyle(.secondary) } else { Text("\(e.by) unchecked").foregroundStyle(.secondary) }
                        }
                        .font(.subheadline)
                    }
                } label: {
                    HStack {
                        Text(Self.dayTitle(d.day))
                        Spacer()
                        Label { Text(verbatim: "\(d.checks)") } icon: { Image(systemName: "checkmark") }.labelStyle(.titleAndIcon).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    @ViewBuilder private func linkRow(_ r: CloudSync.CrewLinkRow) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: (r.label?.isEmpty == false ? r.label! : String(localized: "Crew link"))).font(.body.weight(.medium))
            Group {
                if r.status == "revoked" { Text("Stopped") }
                else if let o = r.last_opened_at { Text("Last opened \(Self.dateTime(o))") }
                else { Text("Sent \(Self.dateOnly(r.created_at)), not opened yet") }
            }
            .font(.subheadline).foregroundStyle(.secondary)
            if r.status == "active", let url = link(r.id) {
                HStack(spacing: 16) {
                    ShareLink(item: url, message: Text(shareText)) { Label("Send again", systemImage: "square.and.arrow.up") }
                    Button { PrivateClipboard.copy(url); model.say(String(localized: "Link copied")) } label: { Label("Copy link", systemImage: "doc.on.doc") }
                    Spacer()
                    Button("Stop", role: .destructive) { stopping = r }
                }
                .buttonStyle(.borderless)
                .font(.subheadline)
            }
        }
        .padding(.vertical, 2)
    }

    /// The address only: the crew's text never names the client.
    private var shareText: String {
        let a = model.bundle.project.address.trimmingCharacters(in: .whitespaces)
        return a.isEmpty ? String(localized: "Employee log: tick each cable when it's run.") : String(localized: "Employee log for \(a): tick each cable when it's run.")
    }

    private func load() async {
        guard app.cloud.signedIn else { return }
        // Before the server has the table, say nothing: the list stays empty.
        rows = (try? await app.cloud.crewLinks(projectId: model.bundle.project.id)) ?? rows
    }

    private func create() async {
        busy = true
        defer { busy = false }
        let token = Proposals.newToken()
        do {
            try await app.cloud.createCrewLink(token: token, projectId: model.bundle.project.id, label: label.trimmingCharacters(in: .whitespaces))
            label = ""
            await load()
            if let url = link(token) {
                PrivateClipboard.copy(url)
                model.say(String(localized: "Link copied — paste it into a text to the crew"))
            }
        } catch {
            model.say(error.localizedDescription)
        }
    }

    private func stop(_ r: CloudSync.CrewLinkRow) async {
        do { try await app.cloud.stopCrewLink(r.id); await load() } catch { model.say(error.localizedDescription) }
        stopping = nil
    }

    static func entryText(_ e: CrewLinks.Entry, room: String) -> String {
        let mark = e.checked ? "✓" : "↺"
        return room.isEmpty ? "\(mark) \(e.label)" : "\(mark) \(e.label) · \(room)"
    }

    // MARK: dates (the server writes ISO 8601 with up to 6 fraction digits)

    static func parse(_ iso: String) -> Date? {
        let plain = iso.replacingOccurrences(of: #"\.\d+"#, with: "", options: .regularExpression)
        return (try? Date.ISO8601FormatStyle().parse(plain)) ?? (try? Date(plain, strategy: .iso8601))
    }
    static func localDay(_ iso: String) -> String {
        guard let d = parse(iso) else { return String(iso.prefix(10)) }
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
    static func dayTitle(_ day: String) -> String {
        guard let d = parse("\(day)T12:00:00Z") else { return day }
        return d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year())
    }
    static func time(_ iso: String) -> String { parse(iso)?.formatted(date: .omitted, time: .shortened) ?? "" }
    static func dateTime(_ iso: String) -> String { parse(iso)?.formatted(date: .abbreviated, time: .shortened) ?? iso }
    static func dateOnly(_ iso: String) -> String { parse(iso)?.formatted(date: .abbreviated, time: .omitted) ?? iso }
}
