import XCTest
@testable import PinPlanCore

final class QuoteDefaultsTests: XCTestCase {
    func testReadsTheCompanyConfig() {
        let d = QuoteDefaults(config: ["depositPct": 10, "quoteValidDays": 45, "kinds": ["quote": ["label": "Quote"]]])
        XCTAssertEqual(d, QuoteDefaults(depositPct: 10, validDays: 45))
    }

    func testMissingValuesUseTheWebDefaults() {
        XCTAssertEqual(QuoteDefaults(config: nil), .builtIn)
        XCTAssertEqual(QuoteDefaults(config: ["depositPct": "ten"]), .builtIn)
        XCTAssertEqual(QuoteDefaults(config: ["depositPct": 0, "quoteValidDays": 0]), QuoteDefaults(depositPct: 0, validDays: 0))
    }

    func testFieldText() {
        XCTAssertEqual(QuoteDefaults(depositPct: 10, validDays: 30).depositText, "10")
        XCTAssertEqual(QuoteDefaults(depositPct: 12.5, validDays: 0).depositText, "12.5")
        XCTAssertEqual(QuoteDefaults(depositPct: 0, validDays: 0).depositText, "")
        XCTAssertEqual(QuoteDefaults(depositPct: 0, validDays: 0).validText, "")
    }

    func testClampsOddValues() {
        XCTAssertEqual(QuoteDefaults(depositPct: 140, validDays: -3), QuoteDefaults(depositPct: 100, validDays: 0))
    }

    func testMergeKeepsTheRestOfTheConfig() {
        let c = QuoteDefaults(depositPct: 10, validDays: 30).merged(into: ["kinds": ["quote": ["format": "Q-{0000}"]], "depositPct": 50, "updatedAt": "2026-01-01T00:00:00.000Z"], now: "2026-12-20T17:00:00.000Z")
        XCTAssertEqual(c["depositPct"] as? Double, 10)
        XCTAssertEqual(c["quoteValidDays"] as? Int, 30)
        XCTAssertEqual(c["updatedAt"] as? String, "2026-12-20T17:00:00.000Z")
        XCTAssertNotNil(c["kinds"])
    }
}
