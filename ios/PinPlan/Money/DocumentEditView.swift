import SwiftUI
import PinPlanCore

/// Edit a draft (or a finalized quote or invoice the client doesn't have yet): client, lines, tax, discount, deposit,
/// dates and notes. Saving sends only what changed; the server works out the totals (the web's own code).
struct DocumentEditView: View {
    let model: EditorModel
    let original: SalesDoc
    @Environment(\.dismiss) private var dismiss
    @State private var draft: DocEditDraft
    @State private var editingLine: DocLineDraft?
    @State private var saving = false
    @State private var error: String?

    init(model: EditorModel, original: SalesDoc) {
        self.model = model
        self.original = original
        _draft = State(initialValue: DocEditDraft(original))
    }

    private var currency: String { original.currency }

    var body: some View {
        SentenceForm {
            Section(sentence: String(localized: "Client")) {
                TextField("Name", text: $draft.clientName).textContentType(.name)
                TextField("Company (optional)", text: $draft.clientCompany)
                TextField("Email", text: $draft.clientEmail).textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Phone", text: $draft.clientPhone).textContentType(.telephoneNumber).keyboardType(.phonePad)
                TextField("Job site address", text: $draft.siteAddress, axis: .vertical)
            }
            Section(sentence: String(localized: "Details")) {
                TextField(original.kind == .invoice ? "Title (default: Invoice)" : "Title (default: Quote)", text: $draft.title)
                DayField(title: String(localized: "Date"), day: $draft.issueDate)
                if original.kind == .invoice { DayField(title: String(localized: "Due date"), day: $draft.dueDate) }
                if original.kind == .quote { DayField(title: String(localized: "Valid until"), day: $draft.validUntil) }
            }
            Section {
                ForEach(draft.lines) { l in
                    Button { editingLine = l } label: { LineRow(line: l, currency: currency) }
                        .tint(.primary)
                }
                .onDelete { draft.lines.remove(atOffsets: $0) }
                .onMove { draft.lines.move(fromOffsets: $0, toOffset: $1) }
                Button { editingLine = DocLineDraft(description: "", qty: 1, unitPrice: 0, taxable: true) } label: { Label("Add a line", systemImage: "plus") }
                Button { editingLine = DocLineDraft(isSection: true, description: "") } label: { Label("Add a section heading", systemImage: "text.badge.plus") }
            } header: {
                HStack { SentenceHeader(title: String(localized: "Lines")); Spacer(); EditButton().font(.subheadline) }
            } footer: {
                Text("Subtotal before tax and discounts: \(SalesDocs.money(draft.roughSubtotal, currency: currency))")
            }
            Section(sentence: String(localized: "Tax, discount and deposit")) {
                if draft.taxEditable {
                    PercentField(title: String(localized: "Sales tax %"), value: $draft.taxRate)
                } else {
                    Text("This document has several taxes. Change them on the web.").font(.footnote).foregroundStyle(.secondary)
                }
                AdjustField(title: String(localized: "Discount"), value: $draft.discount, currency: currency)
                if original.kind == .quote { AdjustField(title: String(localized: "Deposit on approval"), value: $draft.deposit, currency: currency) }
            }
            Section(sentence: String(localized: "Notes and terms")) {
                TextField("Notes for the client", text: $draft.notes, axis: .vertical).lineLimit(2...8)
                TextField("Terms", text: $draft.terms, axis: .vertical).lineLimit(2...8)
            }
        }
        .navigationTitle(original.number ?? (original.kind == .invoice ? String(localized: "Edit invoice") : String(localized: "Edit quote")))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                if saving { ProgressView() } else { Button("Save") { save() }.disabled(!draft.hasChanges) }
            }
        }
        .interactiveDismissDisabled(draft.hasChanges)
        .sheet(item: $editingLine) { l in
            NavigationStack {
                LineEditor(line: l, currency: currency) { saved in
                    if let i = draft.lines.firstIndex(where: { $0.id == saved.id }) { draft.lines[i] = saved } else { draft.lines.append(saved) }
                }
            }
            .presentationDetents([.medium, .large])
        }
        .alert("Couldn't save", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func save() {
        if let p = draft.problem { error = tr(p); return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await DocumentsService.run(AppDocs.save(original, patch: draft.patch), model: model)
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct LineRow: View {
    let line: DocLineDraft
    let currency: String
    var body: some View {
        if line.isSection {
            Text(line.description.isEmpty ? String(localized: "Section") : line.description).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
        } else {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.description.isEmpty ? String(localized: "New line") : line.description)
                    Text("\(line.qty.formatted()) × \(SalesDocs.money(line.unitPrice, currency: currency))\(line.taxable ? "" : " · " + String(localized: "no tax"))\(line.optional ? " · " + String(localized: "optional") : "")")
                        .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                }
                Spacer()
                Text(SalesDocs.money(line.gross, currency: currency)).monospacedDigit()
            }
        }
    }
}

/// One line: description, quantity, price, taxable, optional; or a section heading.
private struct LineEditor: View {
    @State var line: DocLineDraft
    let currency: String
    let onSave: (DocLineDraft) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    init(line: DocLineDraft, currency: String, onSave: @escaping (DocLineDraft) -> Void) {
        _line = State(initialValue: line)
        self.currency = currency
        self.onSave = onSave
    }

    var body: some View {
        SentenceForm {
            if line.isSection {
                TextField("Heading, e.g. Cameras", text: $line.description).focused($focused)
            } else {
                Section {
                    TextField("Description", text: $line.description, axis: .vertical).focused($focused)
                    TextField("Details (optional)", text: $line.details, axis: .vertical)
                }
                Section {
                    LabeledContent("Quantity") {
                        TextField("1", value: $line.qty, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Unit price") {
                        TextField("0", value: $line.unitPrice, format: .currency(code: currency)).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Amount", value: SalesDocs.money(line.gross, currency: currency))
                }
                Section {
                    Toggle("Taxable", isOn: $line.taxable)
                    Toggle("Optional (shown, not counted)", isOn: $line.optional)
                }
            }
        }
        .navigationTitle(line.isSection ? "Section heading" : "Line")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { onSave(line); dismiss() }.disabled(line.description.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .onAppear { if line.description.isEmpty { focused = true } }
    }
}

/// A YYYY-MM-DD day as a date picker, or none.
struct DayField: View {
    let title: String
    @Binding var day: String

    var body: some View {
        if let date = Self.date(day) {
            HStack {
                DatePicker(title, selection: Binding(get: { date }, set: { day = Self.string($0) }), displayedComponents: .date)
                Button { day = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }.buttonStyle(.plain)
                    .accessibilityLabel("Clear \(title)")
            }
        } else {
            Button { day = Self.string(Date()) } label: { LabeledContent(title) { Text("Add").foregroundStyle(.tint) } }.tint(.primary)
        }
    }

    static func date(_ s: String) -> Date? {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f.date(from: s)
    }
    static func string(_ d: Date) -> String {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }
}

/// An optional percentage.
private struct PercentField: View {
    let title: String
    @Binding var value: Double?
    var body: some View {
        LabeledContent(title) {
            TextField("None", value: $value, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
        }
    }
}

/// None, a percentage, or a fixed amount.
private struct AdjustField: View {
    let title: String
    @Binding var value: DocAdjust?
    let currency: String

    private var mode: Binding<Int> {
        Binding(get: { value == nil ? 0 : (value!.isPct ? 1 : 2) }, set: { m in
            switch m {
            case 0: value = nil
            case 1: value = DocAdjust(isPct: true, value: value?.isPct == true ? value!.value : 0)
            default: value = DocAdjust(isPct: false, value: value?.isPct == false ? value!.value : 0)
            }
        })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker(title, selection: mode) {
                Text("None").tag(0)
                Text("%").tag(1)
                Text(currency).tag(2)
            }
            if let v = value {
                TextField(v.isPct ? "Percent" : "Amount", value: Binding(get: { v.value }, set: { value = DocAdjust(isPct: v.isPct, value: $0) }), format: .number)
                    .keyboardType(.decimalPad)
                    .textFieldStyle(.roundedBorder)
            }
        }
    }
}
