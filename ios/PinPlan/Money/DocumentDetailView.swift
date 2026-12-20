import SwiftUI
import PinPlanCore

/// One quote or invoice: what it says, what it comes to, and what can be done with it (edit, send, invoice from a
/// quote, record a payment, void or delete). Every change goes through the server (DocumentsService).
struct DocumentDetailView: View {
    let model: EditorModel
    let documentId: String
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var sending = false
    @State private var invoicing = false
    @State private var paying = false
    @State private var confirmVoid = false
    @State private var confirmDelete = false
    @State private var confirmAnswer: Bool?
    @State private var approving = false
    @State private var working = false
    @State private var error: String?

    private var doc: SalesDoc? { model.bundle.salesDocs.first { $0.id == documentId && $0.deleted != true } }

    var body: some View {
        Group {
            if let d = doc { content(d) } else { ContentUnavailableView("Not found", systemImage: "doc", description: Text("This quote or invoice was deleted.")) }
        }
        .navigationTitle(doc.map(SalesDocs.name) ?? String(localized: "Quote"))
        .navigationBarTitleDisplayMode(.inline)
        .alert("Couldn't do that", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    @ViewBuilder private func content(_ d: SalesDoc) -> some View {
        let day = FieldDocs.localDay(isoNow())
        let status = SalesDocs.displayStatus(d, day: day)
        let actions = AppDocs.actions(d)
        SentenceList {
            Section {
                LabeledContent("Status") { Text(tr(status.label, context: "Document status")) }
                if !d.client.name.isEmpty { LabeledContent("Client", value: d.client.name) }
                if let day = d.issueDate, !day.isEmpty { LabeledContent("Date", value: day) }
                if d.kind == .quote, let v = d.validUntil, !v.isEmpty { LabeledContent("Valid until", value: v) }
                if d.kind == .invoice, let v = d.dueDate, !v.isEmpty { LabeledContent("Due", value: v) }
                if let t = SalesDocs.invoiceTypeText(d) { LabeledContent("Type", value: t) }
            }
            if d.kind == .quote, d.status == .accepted { approvedSection(d) }
            if d.kind == .quote, d.status == .declined {
                Section {
                    let who = (d.signerName ?? "").isEmpty ? String(localized: "Declined") : String(localized: "Declined by \(d.signerName ?? "")")
                    Label(who + ((d.clientNote ?? "").isEmpty ? "." : ": “\(d.clientNote ?? "")”"), systemImage: "xmark.seal").foregroundStyle(.red)
                }
            }
            Section(sentence: String(localized: "Lines")) {
                let lines = d.lines.map(DocLineDraft.init(json:))
                if lines.isEmpty { Text("No lines yet.").foregroundStyle(.secondary) }
                ForEach(lines) { l in
                    if l.isSection {
                        Text(l.description).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                    } else {
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(l.description)
                                Text("\(l.qty.formatted()) × \(SalesDocs.money(l.unitPrice, currency: d.currency))\(l.optional ? " · " + String(localized: "optional") : "")")
                                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                            }
                            Spacer()
                            Text(SalesDocs.money(l.gross, currency: d.currency)).monospacedDigit().foregroundStyle(l.optional ? .secondary : .primary)
                        }
                    }
                }
            }
            Section(sentence: String(localized: "Totals")) {
                LabeledContent("Subtotal", value: SalesDocs.money(d.subtotal, currency: d.currency))
                if d.discountTotal > 0 { LabeledContent("Discount", value: "−" + SalesDocs.money(d.discountTotal, currency: d.currency)) }
                if d.taxTotal > 0 { LabeledContent("Tax", value: SalesDocs.money(d.taxTotal, currency: d.currency)) }
                LabeledContent { Text(SalesDocs.money(d.total, currency: d.currency)).bold().monospacedDigit() } label: { Text("Total").bold() }
                if d.kind == .invoice, d.status != .draft {
                    LabeledContent("Paid", value: SalesDocs.money(d.amountPaid, currency: d.currency))
                    LabeledContent { Text(SalesDocs.money(d.balanceDue, currency: d.currency)).bold().monospacedDigit() } label: { Text("Balance due").bold() }
                }
            }
            if d.kind == .invoice, d.status != .draft { paymentsSection(d) }
            if !actions.isEmpty {
                Section {
                    ForEach(actions, id: \.self) { a in actionButton(a, d) }
                } footer: {
                    if d.status == .draft { Text("Sending finalizes it: it gets its number and can't be deleted after, only voided.") }
                }
            }
            if let token = d.shareToken, let url = URL(string: AppDocs.linkURL(origin: model.app.settings.serverURL, token: token)) {
                Section {
                    Button { openURL(url) } label: { Label("Open the client's page", systemImage: "safari") }
                    ShareLink(item: url) { Label("Share the client link", systemImage: "square.and.arrow.up") }
                }
            }
        }
        .disabled(working)
        .overlay { if working { ProgressView().controlSize(.large) } }
        .sheet(isPresented: $editing) { NavigationStack { DocumentEditView(model: model, original: d) } }
        .sheet(isPresented: $sending) { NavigationStack { SendDocumentSheet(model: model, documentId: d.id) } }
        .sheet(isPresented: $invoicing) { NavigationStack { InvoiceFromQuoteSheet(model: model, quote: d) } }
        .sheet(isPresented: $paying) { NavigationStack { RecordPaymentSheet(model: model, invoice: d) } }
        .sheet(isPresented: $approving) {
            NavigationStack {
                ApproveSheet(model: model, name: SalesDocs.name(d), deposit: AppDocs.depositAmount(d).map { SalesDocs.money($0, currency: d.currency) }) { note, method in
                    AppDocs.approve(d, note: note, paymentMethod: method)
                }
            }
        }
        .confirmationDialog("Void \(SalesDocs.name(d))?", isPresented: $confirmVoid, titleVisibility: .visible) {
            Button("Void", role: .destructive) { perform(AppDocs.void(d)) }
        } message: { Text("Its number stays used and the client's link stops working. This can't be undone.") }
        .confirmationDialog("Mark this quote declined?", isPresented: Binding(get: { confirmAnswer == false }, set: { if !$0 { confirmAnswer = nil } }), titleVisibility: .visible) {
            Button("Mark declined", role: .destructive) { perform(AppDocs.answer(d, accepted: false)) }
        } message: {
            Text("For when the client said no by phone, text or in person.")
        }
        .confirmationDialog("Delete this draft?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { perform(AppDocs.delete(d), leave: true) }
        }
    }

    @ViewBuilder private func actionButton(_ a: AppDocAction, _ d: SalesDoc) -> some View {
        switch a {
        case .edit: Button { editing = true } label: { Label("Edit", systemImage: "pencil") }
        case .send: Button { sending = true } label: { Label(d.status == .draft ? "Finalize and send" : "Send to client", systemImage: "paperplane") }
        case .resend: Button { sending = true } label: { Label("Send again", systemImage: "paperplane") }
        case .markApproved: Button { approving = true } label: { Label("Mark approved", systemImage: "checkmark.circle") }
        case .markDeclined: Button { confirmAnswer = false } label: { Label("Mark declined", systemImage: "xmark.circle") }
        case .makeInvoice: Button { invoicing = true } label: { Label("Make an invoice", systemImage: "doc.badge.plus") }
        case .recordPayment: Button { paying = true } label: { Label("Record a payment", systemImage: "dollarsign.circle") }
        case .void: Button(role: .destructive) { confirmVoid = true } label: { Label("Void", systemImage: "xmark.circle") }
        case .delete: Button(role: .destructive) { confirmDelete = true } label: { Label("Delete draft", systemImage: "trash") }
        }
    }

    /// Like the web's approved banner: who approved and when (or that the office marked it), how they'll pay, their note,
    /// and the next bill: the deposit until something is billed, then the rest.
    @ViewBuilder private func approvedSection(_ d: SalesDoc) -> some View {
        Section {
            let signer = d.signerName ?? ""
            let who = signer.isEmpty ? String(localized: "Approved") : String(localized: "Approved by \(signer)")
            let office = OfficeApproval(d)
            let when = !(d.respondedAt ?? "").isEmpty ? String(localized: "on \(FieldDocs.localDay(d.respondedAt ?? ""))")
                : office.map { String(localized: "(marked by the office \(Self.stamp($0.at)))") } ?? String(localized: "(marked by the office)")
            Label(who + " " + when, systemImage: "checkmark.seal.fill").foregroundStyle(Color.approved)
            if let pay = Self.payLabel(d.paymentMethod ?? office?.paymentMethod) { LabeledContent("Paying by", value: pay) }
            if let note = d.clientNote, !note.isEmpty { Text(verbatim: "“\(note)”").font(.callout) }
            if let note = office?.note { Text(verbatim: "“\(note)”").font(.callout).foregroundStyle(.secondary) }
            if let next = AppDocs.nextBill(d, in: model.bundle.salesDocs) {
                switch next {
                case .deposit(let amount):
                    Button { invoicing = true } label: { Label("Bill the deposit (\(SalesDocs.money(amount, currency: d.currency)))", systemImage: "banknote") }
                case .rest:
                    Button { invoicing = true } label: { Label("Bill the rest", systemImage: "doc.badge.plus") }
                case .create:
                    Button { invoicing = true } label: { Label("Create invoice", systemImage: "doc.badge.plus") }
                }
            }
        }
    }

    /// Like the web's payments list: the day it was paid, how, the amount, and when it was recorded.
    @ViewBuilder private func paymentsSection(_ d: SalesDoc) -> some View {
        let list = model.bundle.salesPayments.filter { $0.documentId == d.id && $0.deleted != true }.sorted { ($0.date, $0.createdAt) < ($1.date, $1.createdAt) }
        Section(sentence: String(localized: "Payments")) {
            if list.isEmpty { Text("No payments yet.").foregroundStyle(.secondary) }
            ForEach(list) { p in
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline) {
                        let how = tr(AppDocs.paymentMethods.first { $0.id == p.method }?.label ?? p.method)
                        Text(verbatim: "\(p.date) · \(p.amount < 0 ? String(localized: "Refund") + " · " : "")\(how)\((p.reference ?? "").isEmpty ? "" : " #\(p.reference ?? "")")")
                        Spacer()
                        Text(SalesDocs.money(p.amount, currency: d.currency)).monospacedDigit()
                    }
                    if let note = p.note, !note.isEmpty { Text(verbatim: note).font(.caption).foregroundStyle(.secondary) }
                    if !p.createdAt.hasPrefix("1970") { Text("Recorded \(Self.stamp(p.createdAt))").font(.caption).foregroundStyle(.secondary) }
                }
                .strikethrough(p.voided == true)
                .foregroundStyle(p.voided == true ? .secondary : .primary)
            }
        }
    }

    /// Date, time and year a stamp was made, in the device's own format.
    static func stamp(_ iso: String) -> String {
        let parsed = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)) ?? (try? Date.ISO8601FormatStyle().parse(iso))
        guard let date = parsed else { return iso }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    /// The client's choice on the approval page (clientApproval.ts CLIENT_PAY_METHODS).
    static func payLabel(_ id: String?) -> String? {
        switch id {
        case "zelle": return "Zelle"
        case "check": return String(localized: "Check")
        case "wire": return String(localized: "Wire / bank transfer")
        case "cash": return String(localized: "Cash")
        default: return nil
        }
    }

    private func perform(_ body: [String: Any], leave: Bool = false) {
        working = true
        Task {
            defer { working = false }
            do {
                let r = try await DocumentsService.run(body, model: model)
                if r.deleted == true, var gone = doc { gone.deleted = true; model.applyServerDocument(gone) }
                if leave { dismiss() }
            } catch { self.error = error.localizedDescription }
        }
    }
}
