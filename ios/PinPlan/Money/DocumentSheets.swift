import SwiftUI
import PinPlanCore

/// Send to the client: finalize (the database gives the number) and publish the client link, then email it from the
/// company or share it any other way (Messages, copy). The client approves and signs on that page.
struct SendDocumentSheet: View {
    let model: EditorModel
    let documentId: String
    @Environment(\.dismiss) private var dismiss
    @State private var url: URL?
    @State private var email = ""
    @State private var message = ""
    @State private var working = false
    @State private var emailed = false
    @State private var error: String?

    private var doc: SalesDoc? { model.bundle.salesDocs.first { $0.id == documentId } }

    var body: some View {
        SentenceForm {
            if let d = doc {
                if url == nil {
                    Section {
                        Text(d.status == .draft
                             ? "This finalizes \(SalesDocs.name(d)): it gets its number, and the client gets a page where they can see it\(d.kind == .quote ? ", approve and sign" : " and pay")."
                             : "This makes a fresh client link for \(SalesDocs.name(d)). Any earlier link stops working.")
                        Button { publish() } label: {
                            HStack { Text(d.status == .draft ? "Finalize and make the link" : "Make the link"); Spacer(); if working { ProgressView() } }
                        }
                        .disabled(working)
                    }
                } else if let url {
                    Section(sentence: String(localized: "Client link")) {
                        Text(url.absoluteString).font(.footnote).textSelection(.enabled).foregroundStyle(.secondary)
                        ShareLink(item: url, subject: Text(SalesDocs.name(d)), message: Text(shareText(d))) { Label("Share (Messages, Mail, copy…)", systemImage: "square.and.arrow.up") }
                        Button { PrivateClipboard.copy(url); model.say(String(localized: "Link copied")) } label: { Label("Copy link", systemImage: "doc.on.doc") }
                    }
                    Section {
                        TextField("Client's email", text: $email).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Message (optional)", text: $message, axis: .vertical).lineLimit(2...6)
                        Button { sendEmail(d) } label: {
                            HStack { Label(emailed ? "Emailed" : "Email from the company", systemImage: emailed ? "checkmark.circle" : "envelope"); Spacer(); if working { ProgressView() } }
                        }
                        .disabled(working || emailed || !email.contains("@"))
                    } header: { SentenceHeader(title: String(localized: "Email")) } footer: {
                        Text("Sent from Northpin with your company's name; replies go to your business email (Settings › Company).")
                    }
                }
            }
        }
        .navigationTitle("Send")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        .onAppear { if email.isEmpty { email = doc?.client.email ?? "" } }
        .alert("Couldn't send", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func shareText(_ d: SalesDoc) -> String {
        d.kind == .quote ? "Here is your quote \(SalesDocs.name(d)). You can review, approve and sign it here:" : "Here is your invoice \(SalesDocs.name(d)):"
    }

    private func publish() {
        guard let d = doc else { return }
        working = true
        Task {
            defer { working = false }
            do {
                let r = try await DocumentsService.run(AppDocs.send(d), model: model)
                url = r.url.flatMap(URL.init(string:))
            } catch { self.error = error.localizedDescription }
        }
    }

    private func sendEmail(_ d: SalesDoc) {
        guard let token = doc?.shareToken else { return }
        working = true
        Task {
            defer { working = false }
            do {
                try await DocumentsService.client(model.app).emailDocument(documentId: d.id, linkToken: token, to: email.trimmingCharacters(in: .whitespaces), message: message)
                emailed = true
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// An invoice from a quote: the deposit, a progress percentage, a set amount, everything, or what's left.
struct InvoiceFromQuoteSheet: View {
    let model: EditorModel
    let quote: SalesDoc
    @Environment(\.dismiss) private var dismiss
    @State private var mode = 0
    @State private var pct: Double = 30
    @State private var amount: Double = 0
    @State private var working = false
    @State private var error: String?
    @State private var requestId = DocumentsService.requestId()

    private var billed: [SalesDoc] { AppDocs.invoices(from: quote, in: model.bundle.salesDocs) }
    private var billedTotal: Double { billed.reduce(0) { $0 + $1.total } }

    private var how: AppDocs.InvoiceHow {
        switch mode {
        case 0: return .deposit(pct: pct)
        case 1: return .progress(pct: pct)
        case 2: return .amount(amount)
        case 3: return .full
        default: return .remaining
        }
    }

    var body: some View {
        SentenceForm {
            Section {
                LabeledContent("Quote total", value: SalesDocs.money(quote.total, currency: quote.currency))
                if !billed.isEmpty { LabeledContent("Invoiced so far", value: SalesDocs.money(billedTotal, currency: quote.currency)) }
            }
            Section(sentence: String(localized: "What to bill")) {
                Picker("Invoice for", selection: $mode) {
                    Text("Deposit").tag(0)
                    Text("Progress %").tag(1)
                    Text("Set amount").tag(2)
                    if billed.isEmpty { Text("Everything").tag(3) } else { Text("Remaining balance").tag(4) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                if mode <= 1 {
                    LabeledContent("Percent of the quote") {
                        TextField("30", value: $pct, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Comes to", value: SalesDocs.money((quote.total * pct).rounded() / 100, currency: quote.currency))
                } else if mode == 2 {
                    LabeledContent("Amount") {
                        TextField("0", value: $amount, format: .currency(code: quote.currency)).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                }
            }
            Section {
                Button { make() } label: { HStack { Text("Make the invoice"); Spacer(); if working { ProgressView() } } }
                    .disabled(working || ((mode <= 1) && !(pct > 0 && pct <= 100)) || (mode == 2 && amount <= 0))
            } footer: { Text("It's made as a draft: check it, then send it. Approved change orders are billed from the web.") }
        }
        .navigationTitle("Make an invoice")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        .onAppear {
            if let p = AppDocs.depositPct(quote) { pct = p }
            if !billed.isEmpty { mode = 4 }
        }
        .alert("Couldn't make the invoice", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func make() {
        working = true
        Task {
            defer { working = false }
            do {
                try await DocumentsService.run(AppDocs.invoice(from: quote, how: how, requestId: requestId), model: model)
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// Record money received (or a refund, as a negative amount) on an invoice.
struct RecordPaymentSheet: View {
    let model: EditorModel
    let invoice: SalesDoc
    @Environment(\.dismiss) private var dismiss
    @State private var amount: Double = 0
    @State private var date = Date()
    @State private var method = "check"
    @State private var reference = ""
    @State private var note = ""
    @State private var working = false
    @State private var error: String?
    @State private var requestId = DocumentsService.requestId()

    var body: some View {
        SentenceForm {
            Section {
                LabeledContent("Balance due", value: SalesDocs.money(invoice.balanceDue, currency: invoice.currency))
                LabeledContent("Amount") {
                    TextField("0", value: $amount, format: .currency(code: invoice.currency)).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                }
                DatePicker("Date", selection: $date, displayedComponents: .date)
                Picker("Method", selection: $method) {
                    ForEach(AppDocs.paymentMethods, id: \.id) { m in Text(tr(m.label)).tag(m.id) }
                }
                TextField("Check number or reference (optional)", text: $reference)
                TextField("Note (optional)", text: $note, axis: .vertical)
            } footer: { Text("Enter a refund as a negative amount.") }
            Section {
                Button { save() } label: { HStack { Text("Record payment"); Spacer(); if working { ProgressView() } } }
                    .disabled(working || amount == 0)
            }
        }
        .navigationTitle("Record a payment")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        .onAppear {
            if amount == 0 { amount = max(0, invoice.balanceDue) }
            if let m = invoice.options?.objectValue?["clientPayMethod"]?.stringValue {
                method = m == "wire" ? "ach" : (AppDocs.paymentMethods.contains { $0.id == m } ? m : method)
            }
        }
        .alert("Couldn't record the payment", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func save() {
        working = true
        Task {
            defer { working = false }
            do {
                try await DocumentsService.run(AppDocs.payment(invoice, amount: amount, date: DayField.string(date), method: method, reference: reference, note: note, requestId: requestId), model: model)
                model.say(String(localized: "Payment recorded"))
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// "Mark approved" by the office (the client said yes by phone, text or in person), like the web's dialog: how they said
/// yes and how they'll pay, both optional. The server stamps the time, drafts the deposit invoice and approves the job.
struct ApproveSheet: View {
    let model: EditorModel
    /// What is approved (the quote's name or the link's title).
    let name: String
    /// The deposit the draft invoice will be for, when there is one.
    let deposit: String?
    /// The request for the server, from the note and payment method.
    let request: (_ note: String, _ paymentMethod: String?) -> [String: Any]
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var method = ""
    @State private var working = false
    @State private var error: String?

    var body: some View {
        SentenceForm {
            Section {
                TextField("OK'd by text", text: $note, axis: .vertical)
            } header: { Text("How the client said yes (optional)") }
            Section {
                Picker("How they'll pay (optional)", selection: $method) {
                    Text("Not said").tag("")
                    ForEach(OfficeApproval.payMethods, id: \.self) { m in Text(DocumentDetailView.payLabel(m) ?? m).tag(m) }
                }
            } footer: {
                if let deposit {
                    Text("The quote is approved with today's date and time, the job moves to Approved, and the \(deposit) deposit invoice is drafted for you to check. Nothing is sent to the client.")
                } else {
                    Text("The quote is approved with today's date and time and the job moves to Approved. Nothing is sent to the client.")
                }
            }
            Section {
                Button { save() } label: { HStack { Text("Mark approved"); Spacer(); if working { ProgressView() } } }
                    .disabled(working)
            }
        }
        .navigationTitle(Text(verbatim: name))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        .alert("Couldn't do that", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func save() {
        working = true
        Task {
            defer { working = false }
            do {
                let r = try await DocumentsService.run(request(note, method.isEmpty ? nil : method), model: model)
                DocumentsService.approveJobHere(model)
                model.say(r.deposit != nil ? String(localized: "Marked approved — the deposit invoice is drafted for you to check") : String(localized: "Marked approved"))
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}
