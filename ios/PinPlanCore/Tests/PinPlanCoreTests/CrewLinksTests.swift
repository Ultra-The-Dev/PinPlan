import XCTest
@testable import PinPlanCore

final class CrewLinksTests: XCTestCase {
    private func mk(_ id: String, _ install: InstallState? = nil, tentative: Bool = false) -> Marker {
        var m = Marker(id: id, projectId: "p", sheetId: "s", deviceTypeId: "cam-indoor", x: 0.5, y: 0.5, label: id, room: "Hall", tentative: tentative)
        m.install = install
        return m
    }

    func testUrl() {
        XCTAssertEqual(CrewLinks.url(base: "northpin.app/", token: "abc"), "https://northpin.app/w?t=abc")
    }

    func testRanCountSkipsOptional() {
        let ran = InstallProgress.apply(nil, to: .roughed, by: "Ivan", at: "2026-12-05T15:00:00.000Z", note: "Employee log")
        let c = CrewLinks.ranCount([mk("a", ran), mk("b"), mk("c", tentative: true)])
        XCTAssertEqual(c.ran, 1)
        XCTAssertEqual(c.total, 2)
    }

    func testLogByDayNewestFirstWithoutTheAppsOwnChanges() {
        let a = InstallProgress.apply(nil, to: .roughed, by: "Ivan", at: "2026-12-05T15:00:00.000Z", note: "Employee log")
        let b0 = InstallProgress.apply(nil, to: .roughed, by: "Oleg", at: "2026-12-04T15:00:00.000Z", note: "Employee log")
        let b = InstallProgress.apply(b0, to: .planned, by: "Oleg", at: "2026-12-05T16:00:00.000Z", note: "Employee log: unchecked")
        let c = InstallProgress.apply(nil, to: .installed, by: "Office", at: "2026-12-05T17:00:00.000Z")
        let log = CrewLinks.log([mk("a", a), mk("b", b), mk("c", c)]) { String($0.prefix(10)) }
        XCTAssertEqual(log.map(\.day), ["2026-12-05", "2026-12-04"])
        XCTAssertEqual(log[0].entries.map { [$0.markerId, $0.by, $0.checked ? "y" : "n"] }, [["b", "Oleg", "n"], ["a", "Ivan", "y"]])
        XCTAssertEqual(log[0].checks, 1)
    }

    func testResetLeavesOneEntry() {
        let s = InstallProgress.resetState(by: "Olga", at: "2026-12-05T15:00:00.000Z")
        XCTAssertEqual(s.status, .planned)
        XCTAssertEqual(s.history?.count, 1)
        XCTAssertEqual(s.history?.first?.note, "Reset")
    }
}
