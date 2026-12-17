import XCTest
@testable import PinPlanCore

/// Sales tax per line and the Material / Labor split: the same cases as the web app's tests/estimateTax.test.ts.
final class EstimateTaxTests: XCTestCase {
    func charge(_ id: String, _ description: String, qty: Double, unit: String, price: Double, labor: Bool = false, sort: Double) -> EstimateLine {
        var l = EstimateLine(id: id, projectId: "p", key: "custom:\(id)")
        l.description = description; l.qty = qty; l.unit = unit; l.unitPrice = price; l.sort = sort
        if labor { l.labor = true }
        return l
    }

    /// The owner's proposal: 32 added charges, $25,387.96, of which $12,902.96 is equipment and $12,485.00 labor.
    func ownerLines() -> [EstimateLine] {
        var out: [EstimateLine] = []
        for i in 0..<19 { out.append(charge("m\(i)", "Equipment \(i + 1)", qty: 4, unit: "each", price: 150, sort: Double(i + 1))) }
        out.append(charge("m19", "Rack and patch panel", qty: 1, unit: "each", price: 1502.96, sort: 20))
        for i in 0..<11 { out.append(charge("l\(i)", "Install labor \(i + 1)", qty: 8, unit: "hr", price: 125, labor: true, sort: Double(21 + i))) }
        out.append(charge("l11", "Programming and system setup", qty: 1, unit: "each", price: 1485, labor: true, sort: 32))
        return out
    }

    func pricing(taxLabor: Bool? = nil, mode: LaborMode = .separate) -> PricingSettings {
        var p = Catalog.defaultPricing
        p.taxPct = 8.875; p.taxLabor = taxLabor; p.laborMode = mode
        return p
    }

    func testOwnersExampleTaxesMaterialOnly() {
        let e = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(taxLabor: false), overrides: ownerLines())
        XCTAssertEqual(e.lines.count, 32)
        XCTAssertEqual(e.subtotal, 25387.96)
        XCTAssertEqual(e.materialSubtotal, 12902.96)
        XCTAssertEqual(e.laborSubtotal, 12485)
        XCTAssertEqual(e.taxableSubtotal, 12902.96)
        XCTAssertEqual(e.tax, Money.round(12902.96 * 8.875 / 100))
        XCTAssertEqual(e.tax, 1145.14)
        XCTAssertEqual(e.total, 26533.10)
        XCTAssertEqual(e.lines.filter(\.labor).count, 12)
        XCTAssertTrue(e.lines.allSatisfy { $0.labor == !$0.taxable })
        XCTAssertFalse(e.lines.contains { $0.taxSet })
        XCTAssertTrue(EstimateBuilder.csv(e).contains("Tax (on 12902.96)"))
    }

    func testDefaultSettingTaxesEverythingAsBefore() {
        let e = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(), overrides: ownerLines())
        XCTAssertEqual(e.taxableSubtotal, 25387.96)
        XCTAssertEqual(e.tax, Money.round(25387.96 * 8.875 / 100))
        XCTAssertEqual(e.total, Money.round(25387.96 + e.tax))
    }

    func testProposalLinesCarryTheTax() {
        let e = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(taxLabor: false), overrides: ownerLines())
        let b = ProjectBundle(project: Project(clientName: "C", address: "A"))
        let snap = Proposals.snapshot(bundle: b, catalog: Catalog.seed(), takeoff: Takeoff(floors: [], total: TakeoffBucket()), estimate: e, business: BusinessSettings(),
                                      currency: "USD", taxPct: 8.875, validDays: 30, detail: .lines, depositPct: nil)
        XCTAssertEqual(snap.lines.filter { $0.taxable == false }.count, 12)
        XCTAssertEqual(snap.lines.filter { $0.labor == true }.count, 12)
        XCTAssertNil(snap.lines.first { !$0.key.hasPrefix("custom:l") }?.taxable, "taxed lines leave the flag out, as the web app does")
    }

    func testALinesOwnChoiceWins() {
        var catalog = Catalog.seed()
        if let i = catalog.firstIndex(where: { $0.id == "cam-indoor" }) { catalog[i].unitPrice = 100; catalog[i].laborPrice = 50 }
        var total = TakeoffBucket()
        total.counts = ["cam-indoor": 2]
        let t = Takeoff(floors: [], total: total)
        let plain = EstimateBuilder.build(takeoff: t, catalog: catalog, pricing: pricing(mode: .separate))
        XCTAssertEqual(plain.taxableSubtotal, plain.subtotal)
        XCTAssertEqual(plain.materialSubtotal, 200)
        XCTAssertEqual(plain.laborSubtotal, 100)

        var taxedLabor = EstimateLine(id: "o1", projectId: "p", key: "labor:cam-indoor")
        taxedLabor.taxable = true
        XCTAssertEqual(EstimateBuilder.build(takeoff: t, catalog: catalog, pricing: pricing(taxLabor: false, mode: .separate), overrides: [taxedLabor]).taxableSubtotal, 300)

        var untaxedDevice = EstimateLine(id: "o2", projectId: "p", key: "dev:cam-indoor")
        untaxedDevice.taxable = false
        let e = EstimateBuilder.build(takeoff: t, catalog: catalog, pricing: pricing(mode: .separate), overrides: [untaxedDevice])
        XCTAssertEqual(e.taxableSubtotal, 100)
        XCTAssertEqual(e.tax, 8.88)
        let row = e.lines.first { $0.key == "dev:cam-indoor" }
        XCTAssertEqual(row?.taxable, false)
        XCTAssertEqual(row?.taxSet, true)
        XCTAssertEqual(row?.overridden, false)

        // Combined ("installed") lines stay in Material.
        let combined = EstimateBuilder.build(takeoff: t, catalog: catalog, pricing: pricing(taxLabor: false, mode: .combined))
        XCTAssertEqual(combined.laborSubtotal, 0)
        XCTAssertEqual(combined.taxableSubtotal, 300)
    }

    func testCombinedLaborIsTaxedWithTheMaterial() {
        // Combined: labor is charged with the material as one install price, so the whole amount is taxed, even labor
        // lines set untaxed while labor was separate; separate: those lines stay untaxed.
        let combined = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(taxLabor: false, mode: .combined), overrides: ownerLines())
        XCTAssertEqual(combined.taxableSubtotal, 25387.96)
        XCTAssertFalse(combined.lines.contains { $0.taxSet })
        let pinned = ownerLines().map { o -> EstimateLine in var o = o; if o.labor == true { o.taxable = false }; return o }
        let c2 = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(mode: .combined), overrides: pinned)
        XCTAssertEqual(c2.taxableSubtotal, 25387.96)
        let s2 = EstimateBuilder.build(takeoff: Takeoff(floors: [], total: TakeoffBucket()), catalog: Catalog.seed(), pricing: pricing(mode: .separate), overrides: pinned)
        XCTAssertEqual(s2.total, 26533.10)
    }

    func testResetKeepsTheTaxChoice() {
        var b = ProjectBundle(project: Project(clientName: "C", address: "A"))
        b.upsertEstimateLine(key: "dev:wap") { $0.unitPrice = 5; $0.taxable = false }
        b.resetEstimateLine(key: "dev:wap")
        let live = EstimateBuilder.latestOverrides(b.estimateLines)["dev:wap"]
        XCTAssertEqual(live?.taxable, false)
        XCTAssertNil(live?.unitPrice)
    }

    func testSyncsTaxableAndLaborWithoutInventingValues() {
        let cols = SyncMap.specs[.estimateLines]!.columns
        XCTAssertTrue(cols.contains { $0.local == "taxable" && $0.remote == "taxable" })
        XCTAssertTrue(cols.contains { $0.local == "labor" && $0.remote == "labor" })
        let unset = SyncMap.toRemote(.estimateLines, ["id": "x", "projectId": "p", "key": "custom:a", "updatedAt": "2026-12-01T00:00:00.000Z"])
        XCTAssertTrue(unset["taxable"] is NSNull)
        XCTAssertTrue(unset["labor"] is NSNull)
        let set = SyncMap.toRemote(.estimateLines, ["id": "x", "projectId": "p", "key": "custom:a", "updatedAt": "2026-12-01T00:00:00.000Z", "taxable": false, "labor": true])
        XCTAssertEqual(set["taxable"] as? Bool, false)
        XCTAssertEqual(set["labor"] as? Bool, true)
        let local = SyncMap.toLocal(.estimateLines, set)
        XCTAssertEqual(local["taxable"] as? Bool, false)
        XCTAssertEqual(local["labor"] as? Bool, true)
    }

    func testCompanyPricingSectionCarriesTheLaborSetting() throws {
        var p = Catalog.defaultPricing
        XCTAssertNil(OfficePricing(p).taxLabor)
        p.taxLabor = false
        XCTAssertEqual(OfficePricing(p).taxLabor, false)
        let json = String(data: try JSONEncoder().encode(OfficePricing(Catalog.defaultPricing)), encoding: .utf8) ?? ""
        XCTAssertFalse(json.contains("taxLabor"), "a company that never changed it sends the section as before")
    }
}
