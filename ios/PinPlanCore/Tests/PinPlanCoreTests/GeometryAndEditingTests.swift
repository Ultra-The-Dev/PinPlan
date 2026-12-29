import XCTest
@testable import PinPlanCore

final class GeometryTests: XCTestCase {
    func testParseFeet() {
        XCTAssertEqual(Geometry.parseFeet("12"), 12)
        XCTAssertEqual(Geometry.parseFeet("12'6\""), 12.5)
        XCTAssertEqual(Geometry.parseFeet("12' 6\""), 12.5)
        XCTAssertEqual(Geometry.parseFeet("12ft 6in"), 12.5)
        XCTAssertEqual(Geometry.parseFeet("18\""), 1.5)
        XCTAssertNil(Geometry.parseFeet("abc"))
    }

    func testParseScale() {
        XCTAssertEqual(Geometry.parseScale("1/4\" = 1'-0\"")!, 0.25, accuracy: 1e-9)
        XCTAssertEqual(Geometry.parseScale("1/8\"=1'")!, 0.125, accuracy: 1e-9)
        XCTAssertEqual(Geometry.parseScale("3/16 = 1")!, 0.1875, accuracy: 1e-9)
        XCTAssertEqual(Geometry.parseScale("1:48")!, 0.25, accuracy: 1e-9)
    }

    func testFeetInches() {
        XCTAssertEqual(Geometry.formatFeetInches(12.5), "12'-6\"")
        XCTAssertEqual(Geometry.formatFeetInches(9.999), "10'-0\"")
    }

    func testHomeRunEstimate() {
        let a = Sheet(id: "a", projectId: "p", name: "A", pageNumber: 1, order: 0, imageId: "i", width: 1000, height: 1000, pxPerFt: 10)
        let b = Sheet(id: "b", projectId: "p", name: "B", pageNumber: 2, order: 1, imageId: "i", width: 1000, height: 1000, pxPerFt: 10)
        let m = Marker(projectId: "p", sheetId: "a", deviceTypeId: "cam-indoor", x: 0.1, y: 0.1, label: "x")
        var pricing = Catalog.defaultPricing
        pricing.wireSlackPct = 10; pricing.wireDropFt = 10; pricing.floorHeightFt = 10
        let same = Closet(projectId: "p", sheetId: "a", kind: .equipment, x: 0.4, y: 0.5, name: "EQ")
        XCTAssertEqual(Geometry.estimateHomeRunFt(marker: m, closet: same, sheets: [a, b], pricing: pricing), 87)
        let other = Closet(projectId: "p", sheetId: "b", kind: .equipment, x: 0.4, y: 0.5, name: "EQ")
        XCTAssertEqual(Geometry.estimateHomeRunFt(marker: m, closet: other, sheets: [a, b], pricing: pricing), 98)
    }

    func testLabelsNeverReuseANumberFromAnotherSheet() {
        // Sheet b was floor 1 when CAM-1-01/02 were placed; after reordering, a is floor 1.
        let a = Sheet(id: "a", projectId: "p", name: "A", pageNumber: 1, order: 0, imageId: "i", width: 1000, height: 1000, pxPerFt: 10)
        let b = Sheet(id: "b", projectId: "p", name: "B", pageNumber: 2, order: 1, imageId: "i", width: 1000, height: 1000, pxPerFt: 10)
        let markers = [
            Marker(projectId: "p", sheetId: "b", deviceTypeId: "cam-indoor", x: 0.1, y: 0.1, label: "CAM-1-01"),
            Marker(projectId: "p", sheetId: "b", deviceTypeId: "cam-indoor", x: 0.2, y: 0.1, label: "CAM-1-02"),
            Marker(projectId: "p", sheetId: "a", deviceTypeId: "cam-indoor", x: 0.3, y: 0.1, label: "CAM-1-07-A"),
            Marker(projectId: "p", sheetId: "a", deviceTypeId: "cam-indoor", x: 0.4, y: 0.1, label: "WCAM-1-20"),
        ]
        XCTAssertEqual(Labels.next(abbrev: "CAM", sheetId: "a", sheets: [a, b], markers: markers), "CAM-1-08")
        XCTAssertEqual(Labels.next(abbrev: "CAM", sheetId: "b", sheets: [a, b], markers: markers), "CAM-2-01")
    }

    func testStairRunLength() {
        let r = Run(projectId: "p", sheetId: "s", kind: .stair, points: [], steps: 14, lfPerStep: 3.5)
        XCTAssertEqual(Geometry.runLengthFt(r), 49)
    }
}

final class EditingTests: XCTestCase {
    func bundle() -> (ProjectBundle, [DeviceType]) {
        var b = ProjectBundle(project: Project(id: "p", clientName: "C", address: "A"))
        b.sheets = [
            Sheet(id: "s1", projectId: "p", name: "1st", pageNumber: 1, order: 0, imageId: "i1", width: 1000, height: 800, pxPerFt: 10),
            Sheet(id: "s2", projectId: "p", name: "Cellar", pageNumber: 2, order: 1, imageId: "i2", width: 1000, height: 800, pxPerFt: 10),
        ]
        return (b, Catalog.seed())
    }

    func testNewDeviceFollowsWhereItsKindRuns() {
        var (b, cat) = bundle()
        b.sheets.append(Sheet(id: "s3", projectId: "p", name: "2nd", pageNumber: 3, order: 2, imageId: "i3", width: 1000, height: 800, pxPerFt: 10))
        let cam = cat.first { $0.id == "cam-indoor" }!
        let led = cat.first { $0.kind == .device && $0.category == .lighting }!
        // The second closet comes first in the list, as on the job where it went wrong.
        b.closets = [Closet(id: "8-laundry", projectId: "p", sheetId: "s3", kind: .equipment, x: 0.5, y: 0.5, name: "Laundry"),
                     Closet(id: "R-basement", projectId: "p", sheetId: "s2", kind: .equipment, x: 0.5, y: 0.5, name: "Equipment closet")]
        var m = b.addMarker(type: cam, sheetId: "s1", x: 0.1, y: 0.1)
        b.updateMarker(m.id, pricing: Catalog.defaultPricing) { $0.closetId = "R-basement" }
        m = b.addMarker(type: led, sheetId: "s3", x: 0.1, y: 0.1)
        b.updateMarker(m.id, pricing: Catalog.defaultPricing) { $0.closetId = "8-laundry" }
        // A camera on the laundry floor goes where the job's cameras run; an LED on the 1st floor follows the floor.
        XCTAssertEqual(b.addMarker(type: cam, sheetId: "s3", x: 0.2, y: 0.2).closetId, "R-basement")
        XCTAssertEqual(b.addMarker(type: led, sheetId: "s3", x: 0.3, y: 0.2).closetId, "8-laundry")
        XCTAssertEqual(b.addMarker(type: led, sheetId: "s1", x: 0.3, y: 0.2).closetId, "8-laundry")
        // A kind not placed yet: its category (security, like the camera) wins over the laundry floor's many LEDs.
        let motion = cat.first { $0.id == "motion" }!
        XCTAssertEqual(b.addMarker(type: motion, sheetId: "s3", x: 0.4, y: 0.2).closetId, "R-basement")
    }

    func testAutoHomeRunsAssignsClosetAndFollowsMoves() {
        var (b, cat) = bundle()
        let cam = cat.first { $0.id == "cam-indoor" }!
        let m = b.addMarker(type: cam, sheetId: "s1", x: 0.2, y: 0.2)
        XCTAssertNil(m.closetId)
        b.addCloset(kind: .equipment, sheetId: "s2", x: 0.5, y: 0.5)
        XCTAssertEqual(b.autoHomeRuns(catalog: cat, pricing: Catalog.defaultPricing), 1)
        XCTAssertNotNil(b.liveMarkers[0].closetId)
        let before = b.liveRuns[0].measuredFt!
        b.updateMarker(m.id, pricing: Catalog.defaultPricing) { $0.x = 0.9 }
        XCTAssertEqual(b.liveRuns.count, 1)
        XCTAssertNotEqual(b.liveRuns[0].measuredFt!, before)
        XCTAssertEqual(b.liveRuns[0].points[0], 0.9)
        b.deleteMarker(m.id)
        XCTAssertTrue(b.liveRuns.isEmpty)
        _ = cat
    }

    func testRotateSheetRotatesMarkup() {
        var (b, cat) = bundle()
        b.addMarker(type: cat[0], sheetId: "s1", x: 0.2, y: 0.1)
        b.addRun(Run(projectId: "p", sheetId: "s1", kind: .led, points: [0, 0, 1, 0]))
        b.rotateSheetClockwise("s1", newImageId: "i1r", width: 800, height: 1000)
        XCTAssertEqual(b.liveMarkers[0].x, 0.9, accuracy: 1e-9)
        XCTAssertEqual(b.liveMarkers[0].y, 0.2, accuracy: 1e-9)
        XCTAssertEqual(b.liveRuns[0].points, [1, 0, 1, 1])
        XCTAssertEqual(b.sheets[0].width, 800)
        cat.removeAll()
    }

    func testSetScaleRemeasuresRuns() {
        var (b, _) = bundle()
        b.sheets[0].pxPerFt = nil
        let r = b.addRun(Run(projectId: "p", sheetId: "s1", kind: .led, points: [0, 0, 0.5, 0]))
        XCTAssertNil(r.measuredFt)
        b.setScale(sheetId: "s1", pxPerFt: 20, label: "test", pricing: Catalog.defaultPricing)
        XCTAssertEqual(b.liveRuns[0].measuredFt!, 25, accuracy: 1e-9)
    }

    func testDeleteClosetUnassignsDevices() {
        var (b, cat) = bundle()
        let c = b.addCloset(kind: .equipment, sheetId: "s1", x: 0.5, y: 0.5)
        let m = b.addMarker(type: cat[0], sheetId: "s1", x: 0.1, y: 0.1)
        XCTAssertEqual(m.closetId, c.id)
        b.autoHomeRuns(catalog: cat, pricing: Catalog.defaultPricing)
        b.deleteCloset(c.id)
        XCTAssertNil(b.liveMarkers[0].closetId)
        XCTAssertTrue(b.liveRuns.isEmpty)
    }
}

final class BackupTests: XCTestCase {
    func testReadsBackupExportedByTheWebApp() throws {
        let url = Bundle.module.url(forResource: "web-backup.pinplan", withExtension: "json", subdirectory: "Fixtures")!
        let f = try BackupFile.decode(Data(contentsOf: url))
        XCTAssertEqual(f.projects.count, 1)
        let b = f.projects[0].bundle
        XCTAssertEqual(b.liveSheets.map(\.name), ["Attic", "1st Fl", "2nd Fl", "Cellar"])
        XCTAssertFalse(b.liveMarkers.isEmpty)
        XCTAssertEqual(f.catalog?.count, 19)
        // Takeoff on imported data works and round-trips through our encoder.
        let t = TakeoffCalculator.compute(b)
        XCTAssertEqual(t.total.counts["cam-indoor"], b.liveMarkers.filter { $0.deviceTypeId == "cam-indoor" }.count)
        let again = try BackupFile.decode(f.encoded())
        XCTAssertEqual(again.projects[0].bundle, b)
    }

    func testKnowsWhichFilesAreDocuments() throws {
        var b = ProjectBundle(project: Project(id: "p", clientName: "", address: ""))
        b.sheets = [Sheet(id: "s1", projectId: "p", name: "1", pageNumber: 1, order: 0, imageId: "plan", width: 10, height: 10)]
        var m = Marker(id: "m", projectId: "p", sheetId: "s1", deviceTypeId: "tv", x: 0, y: 0, label: "TV")
        m.photoId = "devphoto"
        b.markers = [m]
        b.photos = [Photo(projectId: "p", imageId: "job1", width: 1, height: 1), Photo(projectId: "p", imageId: "job1", width: 1, height: 1)]
        b.documents = [JobDocument(projectId: "p", name: "Permit.pdf", mime: "application/pdf", size: 3, fileId: "doc1")]
        XCTAssertEqual(b.storedImageIds, ["plan", "devphoto", "job1"])
        XCTAssertEqual(b.storedFileIds, ["doc1"])
        // A web backup lists documents among its images; the entry says which ones they are.
        let entry = BackupFile.ProjectEntry(bundle: b, images: [.init(id: "doc1", mime: "application/pdf", width: 0, height: 0, data: "AAA=")])
        let back = try BackupFile.decode(BackupFile(catalog: [], projects: [entry]).encoded())
        XCTAssertEqual(back.projects[0].documentFileIds, ["doc1"])
        XCTAssertEqual(back.projects[0].images.map(\.mime), ["application/pdf"])
    }

    func testRejectsOtherJSON() {
        XCTAssertThrowsError(try BackupFile.decode(Data("{\"hello\":1}".utf8)))
    }
}

final class ScaleDetectionTests: XCTestCase {
    func testFindsPrintedScales() {
        XCTAssertEqual(Geometry.findScale(in: "A-101 SCALE: 1/4\" = 1'-0\" FLOOR PLAN")!.inchesPerFoot, 0.25, accuracy: 1e-9)
        XCTAssertEqual(Geometry.findScale(in: "ATTIC  SCALE 1/8\"=1'")!.inchesPerFoot, 0.125, accuracy: 1e-9)
        XCTAssertEqual(Geometry.findScale(in: "Scale: 3/16\" = 1'-0\"")!.inchesPerFoot, 0.1875, accuracy: 1e-9)
        XCTAssertEqual(Geometry.findScale(in: "SCALE 1 1/2\" = 1'-0\" DETAIL")!.inchesPerFoot, 1.5, accuracy: 1e-9)
        XCTAssertEqual(Geometry.findScale(in: "PLAN 1:48")!.inchesPerFoot, 0.25, accuracy: 1e-9)
        XCTAssertEqual(Geometry.findScale(in: "SCALE 1/4 IN = 1'-0\"")!.inchesPerFoot, 0.25, accuracy: 1e-9)
    }

    func testPrefersTheScaleAfterTheWordScale() {
        let text = "DETAIL 3/4\" = 1'-0\" (see sheet A5)  ... SCALE: 1/4\" = 1'-0\""
        XCTAssertEqual(Geometry.findScale(in: text)!.inchesPerFoot, 0.25, accuracy: 1e-9)
    }

    func testIgnoresNotToScaleAndPlainText() {
        XCTAssertNil(Geometry.findScale(in: "SCALE: NTS"))
        XCTAssertNil(Geometry.findScale(in: "LED BACKLIT STRIPS 24 LF S21,22,23"))
    }

    func testRotationIsTrackedForTheSourcePDF() {
        var b = ProjectBundle(project: Project(id: "p", clientName: "", address: ""))
        b.sheets = [Sheet(id: "s", projectId: "p", name: "A", pageNumber: 1, order: 0, imageId: "i", width: 10, height: 20)]
        b.rotateSheetClockwise("s", newImageId: "j", width: 20, height: 10)
        b.rotateSheetClockwise("s", newImageId: "k", width: 10, height: 20)
        XCTAssertEqual(b.sheets[0].sourceRotation, 2)
    }
}
