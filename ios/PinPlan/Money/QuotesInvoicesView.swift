import SwiftUI
import PinPlanCore

/// The job's quotes, invoices and credit notes (docs/documents.md "iPad / iPhone"). Office only: technicians never
/// see prices. New ones and every change go through the server (DocumentsService); cloud sync brings the rest down.
struct QuotesInvoicesView: View {
    @Environment(AppModel.self) private var app
    let model: EditorModel
    @Environment(\.openURL) private var openURL
    @State private var creating = false
    @State private var opened: String?
    @State private var error: String?

    var body: some View {
        let docs = model.bundle.liveSalesDocs
        let day = FieldDocs.localDay(isoNow())
        let totals = SalesDocs.totals(docs)
        let currency = docs.first?.currency ?? model.pricing.currency
        SentenceList {
            if !app.cloud.can(.prices) {
                Section { Text("Quotes and invoices are handled by the office.").foregroundStyle(.secondary) }
            } else if docs.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("No quotes or invoices yet").font(.headline)
                        Text(app.cloud.signedIn
                             ? "Make a quote from this job's pricing, or start a blank quote or invoice."
                             : "Sign in to cloud sync to make quotes and invoices on this device.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
                newSection
            } else {
                Section {
                    LabeledContent("Invoiced", value: SalesDocs.money(totals.invoiced, currency: currency))
                    if totals.credited > 0 { LabeledContent("Credited", value: SalesDocs.money(totals.credited, currency: currency)) }
                    LabeledContent("Paid", value: SalesDocs.money(totals.paid, currency: currency))
                    LabeledContent {
                        Text(SalesDocs.money(totals.balanceDue, currency: currency)).bold().foregroundStyle(totals.balanceDue > 0 ? Color.primary : Color.secondary)
                    } label: { Text("Balance due").bold() }
                }
                Section(sentence: String(localized: "Documents")) {
                    let payments = model.bundle.liveSalesPayments
                    ForEach(docs) { d in
                        NavigationLink { DocumentDetailView(model: model, documentId: d.id) } label: {
                            DocRow(doc: d, status: SalesDocs.displayStatus(d, day: day), online: SalesDocs.onlinePaidText(d, payments: payments))
                        }
                    }
                }
                newSection
                Section {
                    webButton
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Make, edit, send and get paid here. Credit notes, change orders and document settings are on the web.")
                        // Online payments (docs/payments.md) are connected on the web only.
                        Text("Clients can pay invoices by card from their link once the office connects Stripe on the web: Settings → Quotes & invoices → Online payments.")
                    }
                }
            }
        }
        .navigationTitle("Quotes & invoices")
        .disabled(creating)
        .overlay { if creating { ProgressView().controlSize(.large) } }
        .navigationDestination(item: $opened) { id in DocumentDetailView(model: model, documentId: id) }
        .alert("Couldn't make it", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    @ViewBuilder private var newSection: some View {
        if app.cloud.signedIn {
            Section(sentence: String(localized: "New")) {
                Button { create(AppDocs.createQuote(jobId: model.bundle.project.id, requestId: DocumentsService.requestId())) } label: {
                    Label("Quote from this job's pricing", systemImage: "doc.text.magnifyingglass")
                }
                Button { create(AppDocs.createBlank(jobId: model.bundle.project.id, kind: .quote, requestId: DocumentsService.requestId())) } label: {
                    Label("Blank quote", systemImage: "doc.badge.plus")
                }
                Button { create(AppDocs.createBlank(jobId: model.bundle.project.id, kind: .invoice, requestId: DocumentsService.requestId())) } label: {
                    Label("Blank invoice", systemImage: "doc.plaintext")
                }
            }
        }
    }

    private func create(_ body: [String: Any]) {
        creating = true
        Task {
            defer { creating = false }
            do {
                let r = try await DocumentsService.run(body, model: model)
                opened = r.document?.id
            } catch { self.error = error.localizedDescription }
        }
    }

    @ViewBuilder private var webButton: some View {
        if let s = BillingLogic.webURL(origin: app.settings.serverURL, path: WebLinks.quotes(job: model.bundle.project.id)), let url = URL(string: s) {
            Button { openURL(url) } label: { Label("Open on the web", systemImage: "safari") }
        } else {
            ServerSetupPrompt(feature: String(localized: "Opening quotes and invoices on the web"))
        }
    }
}

private struct DocRow: View {
    let doc: SalesDoc
    let status: SalesDocDisplayStatus
    /// Paid online through Stripe (from the client's invoice link).
    var online: (key: String, amount: String?)? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 3) {
                Text(SalesDocs.name(doc)).font(.body.weight(.semibold)).monospacedDigit()
                (Text(tr(doc.kind.label) + " · ").foregroundColor(.secondary) + Text(tr(status.label, context: "Document status")).foregroundColor(tone) + Text(dateText).foregroundColor(.secondary))
                    .font(.caption)
                if let t = SalesDocs.invoiceTypeText(doc) {
                    Text(t).font(.caption).foregroundStyle(.secondary)
                }
                if let o = online {
                    Label(o.amount.map { String(format: tr(o.key), $0) } ?? tr(o.key), systemImage: "creditcard")
                        .font(.caption).foregroundStyle(.green)
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 3) {
                Text(SalesDocs.money(doc.total, currency: doc.currency)).monospacedDigit()
                if doc.kind == .invoice && doc.status != .draft && doc.status != .void && doc.balanceDue > 0 {
                    Text("\(SalesDocs.money(doc.balanceDue, currency: doc.currency)) due").font(.caption).monospacedDigit().foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var dateText: String { (doc.issueDate ?? "").isEmpty ? "" : " · " + (doc.issueDate ?? "") }

    private var tone: Color {
        switch status {
        case .overdue, .declined: return .red
        case .paid, .accepted: return .green
        case .ready: return .orange
        default: return .secondary
        }
    }
}
