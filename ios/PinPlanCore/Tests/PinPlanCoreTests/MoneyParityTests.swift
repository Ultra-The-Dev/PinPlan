import XCTest
@testable import PinPlanCore

/// The app's money rules match the website's (documents.ts jobBilling / adjustAmount, proposal.ts).
final class MoneyParityTests: XCTestCase {
    func testDepositPercentCappedAt100() {
        var q = SalesDoc(id: "q", projectId: "p", kind: .quote, status: .accepted, total: 1000)
        q.deposit = .object(["type": .string("pct"), "value": .number(150)])
        XCTAssertEqual(AppDocs.depositAmount(q), 1000)
        q.deposit = .object(["type": .string("pct"), "value": .number(50)])
        XCTAssertEqual(AppDocs.depositAmount(q), 500)
    }

    func testSummaryLikeTheWebsite() {
        var inv = SalesDoc(id: "i1", projectId: "p", kind: .invoice, status: .sent, total: 1000)
        inv.balanceDue = 1000
        let credit = SalesDoc(id: "c1", projectId: "p", kind: .creditNote, status: .sent, total: 200)
        var t = SalesDocs.totals([inv, credit])
        XCTAssertEqual(t.paid, 0, "a credit note on its own isn't a negative payment")
        XCTAssertEqual(t.balanceDue, 1000)

        var over = SalesDoc(id: "i2", projectId: "p", kind: .invoice, status: .paid, total: 1000)
        over.amountPaid = 1100; over.balanceDue = -100
        t = SalesDocs.totals([over])
        XCTAssertEqual(t.balanceDue, 0, "an overpaid invoice owes nothing")
        XCTAssertEqual(t.paid, 1100)

        var old = SalesDoc(id: "q1", projectId: "p", kind: .quote, status: .accepted, total: 5000)
        old.respondedAt = "2026-11-01T10:00:00.000Z"
        var new = SalesDoc(id: "q2", projectId: "p", kind: .quote, status: .accepted, total: 6200)
        new.respondedAt = "2026-12-01T10:00:00.000Z"
        XCTAssertEqual(SalesDocs.totals([new, old]).quotedAccepted, 6200, "the newest approved quote, not the sum")
    }

    func testProposalCarriesCompanyQuoteSettings() throws {
        var b = ProjectBundle(project: Project(clientName: "", address: "1 Test St"))
        b.sheets = []
        let est = EstimateBuilder.build(takeoff: TakeoffCalculator.compute(b), catalog: Catalog.seed(), pricing: Catalog.defaultPricing)
        let s = Proposals.snapshot(bundle: b, catalog: Catalog.seed(), takeoff: TakeoffCalculator.compute(b), estimate: est, business: BusinessSettings(),
                                   currency: "USD", taxPct: 0, validDays: nil, detail: .lines, depositPct: nil,
                                   changeTerms: "Changes by text only.", askPaymentMethod: false, laborMode: .separate)
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as! [String: Any]
        XCTAssertEqual(json["changeTerms"] as? String, "Changes by text only.")
        XCTAssertEqual(json["askPaymentMethod"] as? Bool, false)
        XCTAssertEqual(json["laborMode"] as? String, "separate")
        let d = QuoteDefaults(config: ["changeTerms": "Mine", "askPaymentMethod": false])
        XCTAssertEqual(d.changeTerms, "Mine")
        XCTAssertFalse(d.askPaymentMethod)
        XCTAssertTrue(QuoteDefaults(config: [:]).askPaymentMethod)
    }

    func testProposalTaxOnTaxedLinesOnly() {
        var s = ProposalSnapshot(title: "", message: "", createdAt: "", validUntil: nil, currency: "USD", taxPct: 10, detail: .lines, depositPct: nil, terms: "",
                                 business: .init(name: "", address: "", phone: "", email: "", website: ""), client: .init(name: "", email: "", phone: "", address: ""),
                                 scope: [], floors: [], lines: [])
        s.lines = [.init(key: "a", description: "Material", qty: 1, unit: "ea", unitPrice: 100, total: 100, group: .custom, optional: false, included: false),
                   .init(key: "b", description: "Labor", qty: 1, unit: "ea", unitPrice: 100, total: 100, group: .custom, optional: false, included: false, taxable: false)]
        let t = Proposals.totals(s, chosen: [])
        XCTAssertEqual(t.tax, 10)
        XCTAssertEqual(t.total, 210)
    }
}
