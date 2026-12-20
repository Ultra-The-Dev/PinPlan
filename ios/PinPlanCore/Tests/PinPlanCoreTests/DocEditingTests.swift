import XCTest
@testable import PinPlanCore

/// Editing quotes and invoices in the app (DocEditing.swift): lines keep what the web wrote, only changes are sent,
/// and the actions match what the server allows (src/lib/server/appDocuments.ts, tests/appDocuments.test.ts).
final class DocEditingTests: XCTestCase {
    private func quote() throws -> SalesDoc {
        let json = """
        {"id":"q1","projectId":"p1","kind":"quote","status":"draft","number":null,"client":{"name":"Pat","email":"pat@x.test"},
         "lines":[{"id":"s","kind":"section","description":"Cameras","qty":0,"unitPrice":0,"taxable":false},
                  {"id":"a","kind":"item","description":"Camera","qty":3,"unitPrice":200,"taxable":true,"key":"dev:cam","sku":"C-1","taxIds":["t"]},
                  {"id":"b","description":"Extra camera","qty":1,"unitPrice":250,"taxable":true,"optional":true}],
         "taxes":[{"id":"t","name":"Sales tax","rate":8.875}],"deposit":{"type":"pct","value":30},"discount":null,
         "currency":"USD","subtotal":600,"discountTotal":0,"taxTotal":53.25,"total":653.25,"amountPaid":0,"balanceDue":653.25,
         "source":"estimate","createdAt":"2026-12-17T10:00:00.000Z","updatedAt":"2026-12-17T10:00:05.000Z","futureField":{"x":1}}
        """
        return try JSONDecoder().decode(SalesDoc.self, from: Data(json.utf8))
    }

    func testUntouchedDraftSendsNothing() throws {
        let d = DocEditDraft(try quote())
        XCTAssertFalse(d.hasChanges)
        XCTAssertEqual(d.taxRate, 8.875)
        XCTAssertEqual(d.deposit, DocAdjust(isPct: true, value: 30))
        XCTAssertEqual(d.roughSubtotal, 600, "optional lines aren't counted")
        XCTAssertTrue(d.lines[0].isSection)
    }

    func testLinesKeepWhatTheWebWrote() throws {
        var d = DocEditDraft(try quote())
        d.lines[1].qty = 4
        let p = d.patch
        XCTAssertEqual(Set(p.keys), ["lines"])
        let lines = try XCTUnwrap(p["lines"] as? [[String: Any]])
        XCTAssertEqual(lines[1]["qty"] as? Double, 4)
        XCTAssertEqual(lines[1]["key"] as? String, "dev:cam")
        XCTAssertEqual(lines[1]["sku"] as? String, "C-1")
        XCTAssertEqual(lines[1]["taxIds"] as? [String], ["t"])
        XCTAssertEqual(lines[2]["optional"] as? Bool, true)
        XCTAssertEqual(lines[0]["kind"] as? String, "section")
        XCTAssertTrue(JSONSerialization.isValidJSONObject(AppDocs.save(try quote(), patch: p)))
    }

    func testOnlyChangedFieldsAreSent() throws {
        let q = try quote()
        var d = DocEditDraft(q)
        d.taxRate = 10
        d.deposit = nil
        d.clientPhone = "555"
        d.notes = "Thanks"
        let p = d.patch
        XCTAssertEqual(Set(p.keys), ["taxes", "deposit", "client", "notes"])
        let tax = try XCTUnwrap((p["taxes"] as? [[String: Any]])?.first)
        XCTAssertEqual(tax["id"] as? String, "t", "the tax keeps its id (lines' taxIds point at it)")
        XCTAssertEqual(tax["rate"] as? Double, 10)
        XCTAssertTrue(p["deposit"] is NSNull)
        XCTAssertEqual((p["client"] as? [String: Any])?["email"] as? String, "pat@x.test")
        let body = AppDocs.save(q, patch: p)
        XCTAssertEqual(body["stamp"] as? String, "2026-12-17T10:00:05.000Z")
        XCTAssertTrue(JSONSerialization.isValidJSONObject(body))
    }

    func testProblems() throws {
        var d = DocEditDraft(try quote())
        d.lines.append(DocLineDraft(description: "  "))
        XCTAssertEqual(d.problem, "Line 4 needs a description.")
        d.lines.removeLast()
        d.dueDate = "soon"
        XCTAssertEqual(d.problem, "Due date must be a date.")
    }

    func testActionsFollowTheServerRules() throws {
        var q = try quote()
        XCTAssertEqual(AppDocs.actions(q), [.edit, .send, .markApproved, .markDeclined, .delete])
        q.status = .sent; q.number = "Q-1"
        XCTAssertEqual(AppDocs.actions(q), [.edit, .send, .markApproved, .markDeclined, .makeInvoice, .void], "finalized, not sent yet: still editable")
        q.shareToken = "tok"
        XCTAssertEqual(AppDocs.actions(q), [.resend, .markApproved, .markDeclined, .makeInvoice, .void])
        q.status = .declined
        XCTAssertEqual(AppDocs.actions(q), [.resend, .markApproved, .void], "a declined quote can still be approved")
        q.status = .accepted
        XCTAssertEqual(AppDocs.actions(q), [.resend, .makeInvoice, .void], "approved by the office: not declined after")
        q.respondedAt = "2026-12-18T10:00:00Z"
        XCTAssertTrue(AppDocs.signedByClient(q))
        XCTAssertEqual(AppDocs.actions(q), [.resend, .makeInvoice, .void], "signed on the link: locked")
        var inv = SalesDoc(id: "i", projectId: "p1", kind: .invoice, status: .sent, total: 100)
        inv.shareToken = "t2"; inv.amountPaid = 40
        XCTAssertEqual(AppDocs.actions(inv), [.resend, .recordPayment])
        inv.status = .void
        XCTAssertEqual(AppDocs.actions(inv), [])
        XCTAssertEqual(AppDocs.depositPct(try quote()), 30)
        XCTAssertEqual(AppDocs.linkURL(origin: "https://northpin.app/", token: "abc"), "https://northpin.app/d?t=abc")
    }

    func testNextBillLikeTheWebBanner() throws {
        var q = try quote()
        XCTAssertNil(AppDocs.nextBill(q, in: [q]), "not approved")
        q.status = .accepted
        XCTAssertEqual(AppDocs.nextBill(q, in: [q]), .deposit((q.total * 30).rounded() / 100))
        q.deposit = nil
        XCTAssertEqual(AppDocs.nextBill(q, in: [q]), .create)
        var inv = SalesDoc(id: "i", projectId: "p1", kind: .invoice, status: .draft, total: 10)
        inv.convertedFrom = q.id
        XCTAssertEqual(AppDocs.nextBill(q, in: [q, inv]), .rest)
        XCTAssertEqual(AppDocs.answer(q, accepted: true)["action"] as? String, "answer")
        XCTAssertEqual(AppDocs.answer(q, accepted: false)["accepted"] as? Bool, false)
    }

    func testMarkApprovedByTheOffice() throws {
        var q = try quote()
        let body = AppDocs.approve(q, note: "  OK'd by text ", paymentMethod: "check")
        XCTAssertEqual(body["action"] as? String, "answer")
        XCTAssertEqual(body["accepted"] as? Bool, true)
        XCTAssertEqual(body["note"] as? String, "OK'd by text")
        XCTAssertEqual(body["paymentMethod"] as? String, "check")
        let bare = AppDocs.approve(q, note: " ", paymentMethod: "bitcoin")
        XCTAssertNil(bare["note"])
        XCTAssertNil(bare["paymentMethod"])
        let link = AppDocs.approveProposal(id: "tok", note: "", paymentMethod: "cash")
        XCTAssertEqual(link["action"] as? String, "approve_proposal")
        XCTAssertEqual(link["id"] as? String, "tok")
        XCTAssertEqual(link["paymentMethod"] as? String, "cash")
        XCTAssertNil(OfficeApproval(q))
        q.options = .object(["officeApproval": .object(["at": .string("2026-12-19T18:30:00.000Z"), "note": .string("In person"), "paymentMethod": .string("zelle")])])
        let o = try XCTUnwrap(OfficeApproval(q))
        XCTAssertEqual(o.at, "2026-12-19T18:30:00.000Z")
        XCTAssertEqual(o.note, "In person")
        XCTAssertEqual(o.paymentMethod, "zelle")
        let r = try JSONDecoder().decode(AppDocResult.self, from: Data(#"{"document":{"id":"q1","projectId":"p1","kind":"quote","status":"accepted"},"deposit":{"id":"deposit-q1","projectId":"p1","kind":"invoice","status":"draft"}}"#.utf8))
        XCTAssertEqual(r.deposit?.id, "deposit-q1")
    }

    func testRequestBodies() throws {
        let q = try quote()
        XCTAssertEqual(AppDocs.invoice(from: q, how: .remaining, requestId: "r")["how"] as? [String: String], ["mode": "final"])
        let pay = AppDocs.payment(q, amount: 100.005, date: "2026-12-17", method: "zelle", reference: "", note: "", requestId: "r")
        XCTAssertEqual(pay["amount"] as? Double, 100.01)
        XCTAssertNil(pay["reference"])
        XCTAssertEqual(AppDocs.paymentMethods.map(\.id), ["check", "ach", "card", "cash", "zelle", "other"])
    }

    func testServerAnswerDecodes() throws {
        let json = #"{"document":{"id":"q1","projectId":"p1","kind":"invoice","status":"partially_paid","number":"INV-0001","client":{"name":"Pat"},"lines":[],"taxes":[],"currency":"USD","total":1000,"amountPaid":400,"balanceDue":600,"createdAt":"x","updatedAt":"y"},"url":"https://northpin.app/d?t=abc","created":true}"#
        let r = try JSONDecoder().decode(AppDocResult.self, from: Data(json.utf8))
        XCTAssertEqual(r.document?.status, .partiallyPaid)
        XCTAssertEqual(r.document?.balanceDue, 600)
        XCTAssertEqual(r.url, "https://northpin.app/d?t=abc")
    }
}
