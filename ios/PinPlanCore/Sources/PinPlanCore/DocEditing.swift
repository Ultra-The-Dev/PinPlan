import Foundation

// Editing quotes and invoices in the app (docs/documents.md "iPad / iPhone"). The app never writes
// sales_documents itself: it sends what changed to the server (POST /api/app/documents), which runs the web's code
// and answers with the saved document. This is the pure part: a document as editable fields, the change to send,
// and the request bodies. Lines keep every key the web wrote (sku, key, taxIds, optional, discount…) so an edit here
// never drops what the app doesn't show.

/// One line of a quote or invoice as the editor shows it.
public struct DocLineDraft: Identifiable, Hashable, Sendable {
    public var id: String
    public var isSection: Bool
    public var description: String
    public var details: String
    public var qty: Double
    public var unitPrice: Double
    public var taxable: Bool
    /// Listed for the client but not counted (the web's "optional" lines).
    public var optional: Bool
    /// Everything else the line carried, sent back unchanged.
    public var extra: [String: JSONValue]

    public init(id: String = newId(), isSection: Bool = false, description: String = "", details: String = "", qty: Double = 1, unitPrice: Double = 0, taxable: Bool = true, optional: Bool = false, extra: [String: JSONValue] = [:]) {
        self.id = id; self.isSection = isSection; self.description = description; self.details = details
        self.qty = qty; self.unitPrice = unitPrice; self.taxable = taxable; self.optional = optional; self.extra = extra
    }

    /// Fields the editor owns ("kind" stays in `extra` for items, so a line without one is sent back without one).
    static let known: Set<String> = ["id", "description", "details", "qty", "unitPrice", "taxable", "optional"]

    public init(json: JSONValue) {
        let o = json.objectValue ?? [:]
        id = o["id"]?.stringValue ?? newId()
        isSection = o["kind"]?.stringValue == "section"
        description = o["description"]?.stringValue ?? ""
        details = o["details"]?.stringValue ?? ""
        qty = o["qty"]?.numberValue ?? 0
        unitPrice = o["unitPrice"]?.numberValue ?? 0
        taxable = o["taxable"]?.boolValue ?? !isSection
        optional = o["optional"]?.boolValue ?? false
        extra = o.filter { !Self.known.contains($0.key) }
    }

    public var json: JSONValue {
        var o = extra
        o["id"] = .string(id)
        o["description"] = .string(description)
        if isSection {
            o["kind"] = .string("section")
            o["qty"] = .number(0); o["unitPrice"] = .number(0); o["taxable"] = .bool(false)
            o["details"] = nil; o["optional"] = nil
        } else {
            if o["kind"] != nil { o["kind"] = .string("item") }
            o["qty"] = .number(qty); o["unitPrice"] = .number(unitPrice); o["taxable"] = .bool(taxable)
            o["details"] = details.isEmpty ? nil : .string(details)
            o["optional"] = optional ? .bool(true) : nil
        }
        return .object(o)
    }

    /// qty × price before any line discount (what the editor shows next to the line; the server works out the rest).
    public var gross: Double { isSection ? 0 : (qty * unitPrice * 100).rounded() / 100 }
}

/// A percentage of, or a fixed amount off (discount) / asked for (deposit).
public struct DocAdjust: Hashable, Sendable {
    public var isPct: Bool
    public var value: Double
    public init(isPct: Bool, value: Double) { self.isPct = isPct; self.value = value }
    init?(json: JSONValue?) {
        guard let o = json?.objectValue, let v = o["value"]?.numberValue else { return nil }
        isPct = o["type"]?.stringValue != "fixed"; value = v
    }
    var json: [String: Any] { ["type": isPct ? "pct" : "fixed", "value": value] }
}

/// A quote or invoice as editable fields.
public struct DocEditDraft: Hashable, Sendable {
    public var title: String
    public var clientName: String
    public var clientCompany: String
    public var clientEmail: String
    public var clientPhone: String
    public var siteAddress: String
    public var lines: [DocLineDraft]
    /// The single tax rate (%), when the document has at most one tax. Nil when it has several (left as they are).
    public var taxRate: Double?
    public let taxEditable: Bool
    public var discount: DocAdjust?
    public var deposit: DocAdjust?
    public var notes: String
    public var terms: String
    public var issueDate: String
    public var dueDate: String
    public var validUntil: String

    private let original: SalesDoc
    private let originalLines: [DocLineDraft]

    public init(_ d: SalesDoc) {
        original = d
        title = d.title ?? ""
        clientName = d.client.name; clientCompany = d.client.company ?? ""; clientEmail = d.client.email ?? ""
        clientPhone = d.client.phone ?? ""; siteAddress = d.client.siteAddress ?? ""
        lines = d.lines.map(DocLineDraft.init(json:))
        originalLines = lines
        taxEditable = d.taxes.count <= 1
        taxRate = taxEditable ? d.taxes.first?.objectValue?["rate"]?.numberValue : nil
        discount = DocAdjust(json: d.discount)
        deposit = DocAdjust(json: d.deposit)
        notes = d.notes ?? ""; terms = d.terms ?? ""
        issueDate = d.issueDate ?? ""; dueDate = d.dueDate ?? ""; validUntil = d.validUntil ?? ""
    }

    /// Sum of counted lines before discounts, fees and tax (the server's answer has the real totals).
    public var roughSubtotal: Double {
        (lines.filter { !$0.isSection && !$0.optional }.reduce(0) { $0 + $1.gross } * 100).rounded() / 100
    }

    /// Only what changed, as the server's `patch` (JSON-ready). Empty: nothing to save.
    public var patch: [String: Any] {
        var p: [String: Any] = [:]
        let o = original
        if title != (o.title ?? "") { p["title"] = title.isEmpty ? NSNull() : title }
        let clientChanged = clientName != o.client.name || clientCompany != (o.client.company ?? "") || clientEmail != (o.client.email ?? "")
            || clientPhone != (o.client.phone ?? "") || siteAddress != (o.client.siteAddress ?? "")
        if clientChanged {
            var c: [String: Any] = ["name": clientName]
            for (k, v) in [("company", clientCompany), ("email", clientEmail), ("phone", clientPhone), ("siteAddress", siteAddress), ("billingAddress", o.client.billingAddress ?? "")] where !v.isEmpty { c[k] = v }
            p["client"] = c
        }
        if lines != originalLines { p["lines"] = lines.map { $0.json.foundation } }
        if taxEditable {
            let oldRate = o.taxes.first?.objectValue?["rate"]?.numberValue
            if taxRate != oldRate {
                if let r = taxRate {
                    var t = o.taxes.first?.objectValue ?? ["id": .string(newId()), "name": .string("Sales tax")]
                    t["rate"] = .number(r)
                    p["taxes"] = [JSONValue.object(t).foundation]
                } else { p["taxes"] = [Any]() }
            }
        }
        if discount != DocAdjust(json: o.discount) { p["discount"] = discount.map { $0.json } ?? NSNull() }
        if deposit != DocAdjust(json: o.deposit) { p["deposit"] = deposit.map { $0.json } ?? NSNull() }
        if notes != (o.notes ?? "") { p["notes"] = notes.isEmpty ? NSNull() : notes }
        if terms != (o.terms ?? "") { p["terms"] = terms.isEmpty ? NSNull() : terms }
        for (key, now, was) in [("issueDate", issueDate, o.issueDate), ("dueDate", dueDate, o.dueDate), ("validUntil", validUntil, o.validUntil)] where now != (was ?? "") {
            p[key] = now.isEmpty ? NSNull() : now
        }
        return p
    }

    public var hasChanges: Bool { !patch.isEmpty }

    /// Why it can't be saved yet, or nil.
    public var problem: String? {
        if let i = lines.firstIndex(where: { !$0.isSection && $0.description.trimmingCharacters(in: .whitespaces).isEmpty }) {
            return String(format: "Line %d needs a description.", i + 1)
        }
        if let r = taxRate, r < 0 || r > 100 { return "The tax rate must be between 0 and 100%." }
        if let d = deposit, d.value < 0 || (d.isPct && d.value > 100) { return "The deposit must be between 0 and 100%." }
        if let d = discount, d.value < 0 || (d.isPct && d.value > 100) { return "The discount must be between 0 and 100%." }
        for (label, day) in [("Date", issueDate), ("Due date", dueDate), ("Valid until", validUntil)] where !day.isEmpty && !SalesDocs.isDay(day) {
            return "\(label) must be a date."
        }
        return nil
    }
}

extension JSONValue {
    /// As Foundation objects, for JSONSerialization.
    public var foundation: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map(\.foundation)
        case .object(let o): return o.mapValues(\.foundation)
        }
    }
}

// MARK: what the app may do with a document (the server checks again)

public enum AppDocAction: String, Sendable {
    case edit, send, resend, markApproved, markDeclined, makeInvoice, recordPayment, void, delete
}

public enum AppDocs {
    /// Like the server's editProblem: drafts, and finalized documents the client doesn't have yet (no payments).
    public static func canEdit(_ d: SalesDoc) -> Bool {
        if d.deleted == true || d.status == .void { return false }
        if d.status == .draft { return true }
        if SalesDocs.wasSent(d) { return false }
        return !(d.kind == .invoice && d.amountPaid > 0)
    }

    /// The actions to offer, in order.
    public static func actions(_ d: SalesDoc) -> [AppDocAction] {
        if d.deleted == true || d.status == .void { return [] }
        var out: [AppDocAction] = []
        if canEdit(d) { out.append(.edit) }
        if d.kind != .creditNote { out.append(d.shareToken == nil ? .send : .resend) }
        // As the web's menu: not on a quote the client signed on its link (locked), nor twice.
        if d.kind == .quote, !signedByClient(d) {
            if d.status != .accepted { out.append(.markApproved) }
            if d.status != .accepted, d.status != .declined { out.append(.markDeclined) }
        }
        if d.kind == .quote, d.status != .draft, d.status != .declined { out.append(.makeInvoice) }
        if d.kind == .invoice, d.status != .draft, d.status != .paid { out.append(.recordPayment) }
        if d.status == .draft { out.append(.delete) } else if !(d.kind == .invoice && d.amountPaid > 0) { out.append(.void) }
        return out
    }

    /// Approved by the client on its link (signed): locked, like the web's editor.
    public static func signedByClient(_ d: SalesDoc) -> Bool { d.kind == .quote && d.status == .accepted && !(d.respondedAt ?? "").isEmpty }

    /// What the approved quote's banner offers, like the web's: bill the deposit (until something is billed), then the rest.
    public enum NextBill: Equatable, Sendable { case deposit(Double), rest, create }

    public static func nextBill(_ quote: SalesDoc, in all: [SalesDoc]) -> NextBill? {
        guard quote.kind == .quote, quote.status == .accepted, quote.deleted != true else { return nil }
        if !invoices(from: quote, in: all).isEmpty { return .rest }
        if let a = depositAmount(quote), a > 0 { return .deposit(a) }
        return .create
    }

    /// The deposit a quote asks for, in money (a percent of its total, or a set amount).
    public static func depositAmount(_ quote: SalesDoc) -> Double? {
        guard let a = DocAdjust(json: quote.deposit), a.value > 0 else { return nil }
        // A percent is capped at 100, as the web (documents.ts adjustAmount).
        let v = a.isPct ? quote.total * min(a.value, 100) / 100 : min(a.value, quote.total)
        return (v * 100).rounded() / 100
    }

    /// The client link for a published document.
    public static func linkURL(origin: String, token: String) -> String {
        origin.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/d?t=" + (token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token)
    }

    // MARK: request bodies for POST /api/app/documents

    public static func createQuote(jobId: String, requestId: String) -> [String: Any] { ["action": "create_quote", "jobId": jobId, "requestId": requestId] }
    public static func createBlank(jobId: String, kind: SalesDocKind, requestId: String) -> [String: Any] { ["action": "create_blank", "jobId": jobId, "kind": kind.rawValue, "requestId": requestId] }
    public static func save(_ d: SalesDoc, patch: [String: Any]) -> [String: Any] { ["action": "save", "id": d.id, "stamp": d.updatedAt, "patch": patch] }
    public static func send(_ d: SalesDoc) -> [String: Any] { ["action": "send", "id": d.id] }
    public static func void(_ d: SalesDoc) -> [String: Any] { ["action": "void", "id": d.id] }
    /// "Mark approved" / "Mark declined": the client said so by phone or text.
    public static func answer(_ d: SalesDoc, accepted: Bool) -> [String: Any] { ["action": "answer", "id": d.id, "accepted": accepted] }
    /// Mark approved by the office (officeApproval.ts): the server stamps the time, drafts the deposit invoice and moves
    /// the job to Approved. The note and payment method are optional (blank = left out).
    public static func approve(_ d: SalesDoc, note: String, paymentMethod: String?) -> [String: Any] {
        officeFields(["action": "answer", "id": d.id, "accepted": true], note: note, paymentMethod: paymentMethod)
    }
    /// Mark approved on a client link the client hasn't answered: its quote (quote-from-<link>), deposit and job.
    public static func approveProposal(id: String, note: String, paymentMethod: String?) -> [String: Any] {
        officeFields(["action": "approve_proposal", "id": id], note: note, paymentMethod: paymentMethod)
    }
    private static func officeFields(_ body: [String: Any], note: String, paymentMethod: String?) -> [String: Any] {
        var out = body
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { out["note"] = String(n.prefix(500)) }
        if let m = paymentMethod, OfficeApproval.payMethods.contains(m) { out["paymentMethod"] = m }
        return out
    }
    public static func delete(_ d: SalesDoc) -> [String: Any] { ["action": "delete", "id": d.id] }

    public enum InvoiceHow: Hashable, Sendable {
        case deposit(pct: Double), progress(pct: Double), amount(Double), full, remaining
        var json: [String: Any] {
            switch self {
            case .deposit(let p): return ["mode": "deposit", "pct": p]
            case .progress(let p): return ["mode": "progress", "pct": p]
            case .amount(let a): return ["mode": "amount", "amount": a]
            case .full: return ["mode": "full"]
            case .remaining: return ["mode": "final"]
            }
        }
    }

    public static func invoice(from quote: SalesDoc, how: InvoiceHow, requestId: String) -> [String: Any] {
        ["action": "invoice_from_quote", "id": quote.id, "requestId": requestId, "how": how.json]
    }

    /// Methods the web records (documents.ts PAYMENT_METHODS), in its order.
    public static let paymentMethods: [(id: String, label: String)] = [
        ("check", "Check"), ("ach", "ACH / bank transfer"), ("card", "Card"), ("cash", "Cash"), ("zelle", "Zelle"), ("other", "Other"),
    ]

    public static func payment(_ invoice: SalesDoc, amount: Double, date: String, method: String, reference: String, note: String, requestId: String) -> [String: Any] {
        var b: [String: Any] = ["action": "record_payment", "id": invoice.id, "requestId": requestId, "amount": (amount * 100).rounded() / 100, "date": date, "method": method]
        if !reference.isEmpty { b["reference"] = reference }
        if !note.isEmpty { b["note"] = note }
        return b
    }

    /// The deposit a quote asks for (its own deposit setting), for the "Make invoice" sheet's first choice.
    public static func depositPct(_ quote: SalesDoc) -> Double? {
        guard let a = DocAdjust(json: quote.deposit), a.value > 0 else { return nil }
        if a.isPct { return a.value }
        return quote.total > 0 ? (a.value / quote.total * 10000).rounded() / 100 : nil
    }

    /// Invoices already made from this quote (not void or deleted).
    public static func invoices(from quote: SalesDoc, in docs: [SalesDoc]) -> [SalesDoc] {
        docs.filter { $0.kind == .invoice && $0.convertedFrom == quote.id && $0.deleted != true && $0.status != .void }
    }
}

/// "Mark approved" by the office, kept in the quote's options (web: officeApproval.ts): when, how the client said yes,
/// how they'll pay.
public struct OfficeApproval: Hashable, Sendable {
    /// clientApproval.ts CLIENT_PAY_METHODS, in that order.
    public static let payMethods = ["zelle", "check", "wire", "cash"]
    public let at: String
    public let note: String?
    public let paymentMethod: String?

    public init?(_ d: SalesDoc) {
        guard case .object(let o)? = d.options, case .object(let a)? = o["officeApproval"], case .string(let at)? = a["at"], !at.isEmpty else { return nil }
        self.at = at
        if case .string(let n)? = a["note"], !n.isEmpty { note = n } else { note = nil }
        if case .string(let m)? = a["paymentMethod"], Self.payMethods.contains(m) { paymentMethod = m } else { paymentMethod = nil }
    }
}

/// The server's answer to every action.
public struct AppDocResult: Decodable, Sendable {
    public let document: SalesDoc?
    /// Mark approved: the deposit invoice drafted with it, when there is one.
    public let deposit: SalesDoc?
    public let url: String?
    public let created: Bool?
    public let deleted: Bool?
}
