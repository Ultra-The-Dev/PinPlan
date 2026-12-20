import Foundation
import PinPlanCore

// Quotes and invoices made and changed from the app (docs/documents.md "iPad / iPhone"). Every change goes to the
// server (POST /api/app/documents), which runs the web's own code as the signed-in person; the saved document comes
// back and is kept on this device at once. Emailing uses the web's /api/documents/email. Needs a connection.
extension APIClient {
    func documentAction(_ body: [String: Any]) async throws -> AppDocResult {
        try await postJSON("api/app/documents", body: body, as: AppDocResult.self)
    }

    struct EmailSent: Decodable { let ok: Bool? }

    /// Email the client link (kind "document"), a payment reminder or a receipt, from the company.
    func emailDocument(documentId: String, linkToken: String, to: String, kind: String = "document", message: String = "") async throws {
        _ = try await postJSON("api/documents/email", body: ["documentId": documentId, "token": linkToken, "to": to, "kind": kind, "message": message], as: EmailSent.self)
    }
}

/// Runs one action against the server and keeps the answer in the open job.
@MainActor
enum DocumentsService {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    static func client(_ app: AppModel) throws -> APIClient {
        guard app.cloud.signedIn, let api = APIClient(settings: app.settings) else {
            throw Failure(message: String(localized: "Sign in to cloud sync to make quotes and invoices on this device."))
        }
        return api
    }

    @discardableResult
    static func run(_ body: [String: Any], model: EditorModel) async throws -> AppDocResult {
        if model.readOnly { throw Failure(message: model.app.cloud.editBlockedMessage ?? String(localized: "Jobs are read-only right now — you can still view and export everything.")) }
        let api = try client(model.app)
        // A quote from pricing is built from the cloud's copy of the job: send this device's pins and prices first
        // (as the web's publishLink syncs before it publishes).
        if body["action"] as? String == "create_quote" { try await syncFirst(model.app.cloud) }
        let r = try await api.documentAction(body)
        if let d = r.document { model.applyServerDocument(d) }
        if let d = r.deposit { model.applyServerDocument(d) }
        model.app.cloud.kick()
        return r
    }

    /// Sync now (waiting for a sync already running) and refuse when it failed: the server must see this device's job.
    static func syncFirst(_ cloud: CloudSync) async throws {
        for _ in 0..<60 where cloud.syncing { try await Task.sleep(for: .milliseconds(250)) }
        await cloud.syncNow()
        if let e = cloud.lastError {
            throw Failure(message: String(localized: "This job couldn't sync first, so the quote would miss your latest changes. \(e)"))
        }
    }

    /// After Mark approved: the server moved the job from Quoting to Approved; this device shows it now too.
    static func approveJobHere(_ model: EditorModel) {
        if model.bundle.project.status == .estimate { model.editSilently { $0.project.status = .approved; $0.project.updatedAt = isoNow() } }
    }

    /// A fresh id for one tap, so a retry after a dropped connection doesn't make a second document or payment.
    static func requestId() -> String { UUID().uuidString }
}
