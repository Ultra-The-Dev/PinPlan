import SwiftUI
import UniformTypeIdentifiers
import PinPlanCore

/// Send the client a link to review the plans and price, pick options and sign online (opens the web app's /p page).
struct ClientProposalView: View {
    @Environment(AppModel.self) private var app
    let model: EditorModel
    @State private var rows: [CloudSync.ProposalRow]?
    @State private var problem: String?
    @State private var busy: String?
    @State private var showForm = false
    @State private var message = ""
    /// The company's usual deposit and validity (Settings › Quotes & invoices); nil until read (the web's defaults meanwhile).
    @State private var defaults: QuoteDefaults?
    /// Typed for this client only; nil = the company's usual value.
    @State private var validDays: String?
    @State private var deposit: String?
    @State private var showTerms = false
    @State private var detail: ProposalSnapshot.Detail = .lines
    @State private var plans = true
    /// "Mark approved" on a link the client hasn't answered (they said yes by phone, text or in person).
    @State private var approving: CloudSync.ProposalRow?

    private var serverReady: Bool { !app.settings.serverURL.trimmingCharacters(in: .whitespaces).isEmpty }
    private func link(_ id: String) -> URL? { URL(string: Proposals.url(base: app.settings.serverURL, token: id)) }

    var body: some View {
        SentenceForm {
            if !app.cloud.signedIn || !serverReady {
                Section {
                    Text("Client links need cloud sync and the Northpin server address (the client opens the link on your web app).")
                        .foregroundStyle(.secondary)
                    if !app.cloud.signedIn { NavigationLink("Set up cloud sync") { CloudSyncView() } }
                    if !serverReady { NavigationLink("Set the Northpin server") { ServerSetupView() } }
                }
            } else {
                ForEach(rows?.filter { $0.status != "revoked" } ?? []) { r in
                    Section { row(r) } header: { Text(statusText(r)).textCase(nil) }
                }
                if rows == nil { Section { ProgressView() } }
                Section {
                    if showForm { form } else {
                        Button {
                            showForm = true
                        } label: { Label((rows ?? []).contains { $0.status != "revoked" } ? String(localized: "Send an updated quote") : String(localized: "Get client link"), systemImage: "signature") }
                    }
                } footer: {
                    if !showForm { Text("The client sees your business details, the scope, the plans, this quote and your terms. Optional items show as add-ons they can tick.") }
                }
                if let n = rows?.filter({ $0.status == "revoked" }).count, n > 0 {
                    Section { Text("\(n) earlier links withdrawn").font(.caption).foregroundStyle(.secondary) }
                }
            }
            if let problem { Section { Text(problem).foregroundStyle(.red).font(.callout) } }
        }
        .navigationTitle("Quote for the client")
        .task {
            async let d = app.cloud.quoteDefaults()
            await refresh()
            if let d = await d { defaults = d }
        }
        .refreshable { await refresh() }
        .sheet(item: $approving) { r in
            NavigationStack {
                ApproveSheet(model: model, name: r.snapshot.title, deposit: r.snapshot.depositPct.flatMap { $0 > 0 ? "\($0.clean)%" : nil }) { note, method in
                    AppDocs.approveProposal(id: r.id, note: note, paymentMethod: method)
                }
            }
        }
    }

    @ViewBuilder private var form: some View {
        TextField("Message to the client", text: $message, axis: .vertical).lineLimit(3...8)
        if showTerms {
            LabeledContent("Valid for (days)") {
                TextField("no limit", text: Binding(get: { validDays ?? usual.validText }, set: { validDays = $0 })).keyboardType(.numberPad).multilineTextAlignment(.trailing)
            }
            LabeledContent("Deposit %") {
                TextField("none", text: Binding(get: { deposit ?? usual.depositText }, set: { deposit = $0 })).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
            }
            Text("Changes here are for this client only. Your usual validity and deposit are in Settings.").font(.caption).foregroundStyle(.secondary)
        } else {
            HStack {
                Text(termsSummary).font(.callout)
                Spacer()
                Button("Change") { showTerms = true }.buttonStyle(.borderless)
            }
        }
        Picker("Prices shown", selection: $detail) { Text("Every line").tag(ProposalSnapshot.Detail.lines); Text("Section totals").tag(ProposalSnapshot.Detail.sections) }
        Toggle("Include the marked-up plans", isOn: $plans)
        HStack {
            Button("Cancel") { showForm = false }.buttonStyle(.bordered)
            Spacer()
            Button { Task { await publish() } } label: { Text(busy ?? String(localized: "Get client link")) }.buttonStyle(.borderedProminent).disabled(busy != nil)
        }
    }

    private var usual: QuoteDefaults { defaults ?? .builtIn }

    private static func number(_ s: String) -> Double? {
        Double(s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")).flatMap { $0.isFinite ? $0 : nil }
    }

    /// Whole days, 0…3650 (a pasted huge number mustn't crash the conversion).
    private static func dayCount(_ v: Double?) -> Int? { v.map { Int(min(3650, max(0, $0)).rounded()) } }

    /// "Deposit 10% · valid 30 days (your defaults)": what the client link will use unless "Change" is tapped.
    private var termsSummary: String {
        if defaults == nil, deposit == nil, validDays == nil { return String(localized: "Reading your usual deposit and validity…") }
        let dep = Self.number(deposit ?? usual.depositText) ?? 0
        let days = Self.dayCount(Self.number(validDays ?? usual.validText)) ?? 0
        let a = dep > 0 ? String(localized: "Deposit \(dep.clean)%") : String(localized: "No deposit")
        let b = days > 0 ? String(localized: "valid \(days) days") : String(localized: "no expiry")
        let mine = deposit == nil && validDays == nil ? " " + String(localized: "(your defaults)") : ""
        return a + " · " + b + mine
    }

    private func approvedQuoteLabel(_ q: SalesDoc) -> String {
        if case .deposit(let amount)? = AppDocs.nextBill(q, in: model.bundle.salesDocs) {
            return String(localized: "Bill the deposit (\(SalesDocs.money(amount, currency: q.currency)))")
        }
        return String(localized: "Open the approved quote")
    }

    private func statusText(_ r: CloudSync.ProposalRow) -> String {
        switch r.status {
        case "sent": return String(localized: "Sent — not opened yet")
        case "viewed": return String(localized: "Opened by the client")
        case "accepted": return String(localized: "Approved")
        case "declined": return String(localized: "Declined")
        default: return r.status.capitalized
        }
    }

    @ViewBuilder private func row(_ r: CloudSync.ProposalRow) -> some View {
        let cur = r.snapshot.currency
        if r.status == "accepted" {
            Label("\(r.client_name ?? String(localized: "The client")) approved · \(Money.format(r.accepted_total ?? 0, currency: cur))", systemImage: "checkmark.seal.fill").foregroundStyle(Color.approved)
            let chosen = r.snapshot.lines.filter { (r.chosen_options ?? []).contains($0.key) }
            if !chosen.isEmpty { Text("Options: \(chosen.map(\.description).joined(separator: ", "))").font(.caption).foregroundStyle(.secondary) }
            if let sig = r.signature, let data = Data(base64Encoded: String(sig.split(separator: ",").last ?? "")), let img = UIImage(data: data) {
                Image(uiImage: img).resizable().scaledToFit().frame(maxHeight: 60).background(.white)
            }
            // The approved quote the server made from this link (documents.ts proposalQuoteId): bill from it, like the web.
            if let q = model.bundle.salesDocs.first(where: { $0.id == "quote-from-" + r.id && $0.deleted != true }) {
                NavigationLink { DocumentDetailView(model: model, documentId: q.id) } label: {
                    Label(approvedQuoteLabel(q), systemImage: "doc.text")
                }
            } else if let d = r.snapshot.depositPct {
                Text("Next: send the \(d.clean)% deposit invoice from Money.").font(.caption).foregroundStyle(.secondary)
            }
        }
        if r.status == "sent" || r.status == "viewed" {
            // Approved by the office while the link stays open (a later signature joins the same quote).
            if let q = model.bundle.salesDocs.first(where: { $0.id == "quote-from-" + r.id && $0.deleted != true }) {
                let office = OfficeApproval(q)
                Label(office.map { String(localized: "Marked approved by the office \(DocumentDetailView.stamp($0.at))") } ?? String(localized: "Approved"), systemImage: "checkmark.seal.fill")
                    .foregroundStyle(Color.approved)
                NavigationLink { DocumentDetailView(model: model, documentId: q.id) } label: {
                    Label(approvedQuoteLabel(q), systemImage: "doc.text")
                }
            } else {
                Button { approving = r } label: { Label("Mark approved", systemImage: "checkmark.circle") }
            }
        }
        if r.status == "declined" { Text("\(r.client_name ?? String(localized: "The client")) declined\(r.client_note.map { ": “\($0)”" } ?? ".")") }
        if let url = link(r.id) {
            ShareLink(item: url, subject: Text(r.snapshot.title), message: Text(verbatim: "Here is your quote — you can review it and approve it online:")) {
                Label("Share link", systemImage: "square.and.arrow.up")
            }
            Button { PrivateClipboard.copy(url); model.say(String(localized: "Link copied")) } label: { Label("Copy link", systemImage: "doc.on.doc") }
            Link(destination: url) { Label("Open", systemImage: "safari") }
        }
        if r.status == "sent" || r.status == "viewed", !model.bundle.salesDocs.contains(where: { $0.id == "quote-from-" + r.id && $0.deleted != true }) {
            Button("Withdraw", role: .destructive) { Task { try? await app.cloud.withdrawProposal(r.id); await refresh() } }
        }
    }

    private func refresh() async {
        guard app.cloud.signedIn else { return }
        do {
            // Plan reviews (no prices) live on the Takeoff tab's "Send plan to client".
            let list = try await app.cloud.proposals(projectId: model.bundle.project.id).filter { !$0.snapshot.isReview }
            rows = list
            applyAcceptance(list)
        } catch { problem = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription }
    }

    /// A client accepted: approve the job and switch on the options they picked (once — the job is then approved).
    private func applyAcceptance(_ list: [CloudSync.ProposalRow]) {
        guard let a = list.first(where: { $0.status == "accepted" }), model.bundle.project.status == .estimate else { return }
        let chosen = Set(a.chosen_options ?? [])
        model.editSilently { b in
            for l in a.snapshot.lines where l.optional { b.upsertEstimateLine(key: l.key) { $0.include = chosen.contains(l.key) } }
            b.project.status = .approved
            b.project.updatedAt = isoNow()
        }
        model.say(a.client_name.map { String(localized: "\($0) approved the quote — job approved") } ?? String(localized: "The client approved the quote — job approved"))
    }

    private func publish() async {
        problem = nil
        busy = String(localized: "Preparing…")
        defer { busy = nil }
        // Never fall back to the built-in 50% / 30 days unseen: read the company's values first.
        if defaults == nil, deposit == nil || validDays == nil {
            defaults = await app.cloud.quoteDefaults()
            if defaults == nil {
                problem = String(localized: "Couldn't read your usual deposit and validity. Check the connection, or set them with Change.")
                return
            }
        }
        let b = model.bundle, catalog = app.catalog, store = app.store
        let pricing = model.pricing
        let est = b.estimate(catalog: catalog, products: app.products, pricing: pricing)
        let takeoff = TakeoffCalculator.compute(b)
        var images: [String: Data] = [:]
        if plans {
            busy = String(localized: "Drawing plans…")
            images = await Task.detached(priority: .userInitiated) { Self.render(b, catalog: catalog, store: store) }.value
        }
        let token = Proposals.newToken()
        let open = (rows ?? []).filter { $0.status == "sent" || $0.status == "viewed" }.map(\.id)
        let business = app.business
        let origin = app.settings.serverURL
        let dep = Self.number(deposit ?? usual.depositText).map { min(100, max(0, $0)) }
        let days = Self.dayCount(Self.number(validDays ?? usual.validText)).flatMap { $0 > 0 ? $0 : nil }
        let terms = usual.changeTerms, askPay = usual.askPaymentMethod, labor = pricing.laborMode
        do {
            try await app.cloud.publishProposal(token: token, projectId: b.project.id, images: images, build: { urls in
                Proposals.snapshot(bundle: b, catalog: catalog, takeoff: takeoff, estimate: est, business: business, currency: pricing.currency,
                                   taxPct: pricing.taxPct, message: message, validDays: days, detail: detail, depositPct: dep, images: urls, origin: origin,
                                   changeTerms: terms, askPaymentMethod: askPay, laborMode: labor)
            }, withdraw: open, progress: { busy = $0 })
            showForm = false
            if let url = link(token) { PrivateClipboard.copy(url); model.say(String(localized: "Client link ready — copied")) }
            await refresh()
        } catch { problem = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription }
    }

    /// Each sheet with devices and lighting (no crew wiring), as JPEG.
    nonisolated static func render(_ b: ProjectBundle, catalog: [DeviceType], store: Store) -> [String: Data] {
        var out: [String: Data] = [:]
        let layers = Set(Layer.allCases).subtracting([.wiring])
        for s in b.liveSheets {
            let k = min(1, 2400 / max(s.width, s.height))
            let size = CGSize(width: s.width * k, height: s.height * k)
            let fmt = UIGraphicsImageRendererFormat()
            fmt.scale = 1
            let img = UIGraphicsImageRenderer(size: size, format: fmt).image { ctx in
                UIColor.white.setFill()
                ctx.fill(CGRect(origin: .zero, size: size))
                PDFExporter.drawSheet(ctx.cgContext, sheet: s, image: store.image(s.imageId), bundle: b, catalog: catalog, layers: layers, labels: false,
                                      in: CGRect(origin: .zero, size: size), symbolScale: 2)
            }
            if let d = img.jpegData(compressionQuality: 0.82) { out[s.id] = d }
        }
        return out
    }
}

/// Copies client links and invite codes for this device only: never to the person's other devices (Universal
/// Clipboard), and gone from the clipboard after 10 minutes, so a link that opens a client's quote doesn't linger.
enum PrivateClipboard {
    static let lifetime: TimeInterval = 10 * 60

    private static var options: [UIPasteboard.OptionsKey: Any] {
        [.localOnly: true, .expirationDate: Date().addingTimeInterval(lifetime)]
    }

    static func copy(_ url: URL) {
        UIPasteboard.general.setItems([[UTType.url.identifier: url, UTType.plainText.identifier: url.absoluteString]], options: options)
    }

    static func copy(_ text: String) {
        UIPasteboard.general.setItems([[UTType.plainText.identifier: text]], options: options)
    }
}
