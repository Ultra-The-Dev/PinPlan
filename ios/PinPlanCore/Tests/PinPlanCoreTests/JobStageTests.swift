import XCTest
@testable import PinPlanCore

/// Complete = installed and fully paid (tests/jobStage.test.ts has the same cases).
final class JobStageTests: XCTestCase {
    private func inv(_ id: String, _ total: Double, _ balance: Double, _ status: SalesDocStatus = .paid) -> SalesDoc {
        var d = SalesDoc(id: id, projectId: "p", kind: .invoice, status: status, total: total)
        d.balanceDue = balance
        d.convertedFrom = "q"
        return d
    }
    private let quote = SalesDoc(id: "q", projectId: "p", kind: .quote, status: .accepted, total: 1000)

    func testCompleteWhenBilledAndPaid() {
        let docs = [quote, inv("d", 100, 0), inv("f", 900, 0)]
        XCTAssertTrue(JobStage.isComplete(.installed, docs: docs))
        XCTAssertFalse(JobStage.isComplete(.approved, docs: docs))
    }

    func testNotCompleteWhileOwedOrDraft() {
        XCTAssertFalse(JobStage.isComplete(.installed, docs: [quote, inv("d", 100, 0)]))
        XCTAssertFalse(JobStage.isComplete(.installed, docs: [quote, inv("d", 100, 0), inv("f", 900, 400, .partiallyPaid)]))
        XCTAssertFalse(JobStage.isComplete(.installed, docs: [quote, inv("d", 100, 0), inv("f", 900, 900, .draft)]))
        XCTAssertFalse(JobStage.isComplete(.installed, docs: []))
        var gone = inv("x", 50, 50, .sent); gone.deleted = true
        XCTAssertTrue(JobStage.isComplete(.installed, docs: [quote, inv("d", 100, 0), inv("f", 900, 0), gone, inv("v", 50, 50, .void)]))
    }
}
