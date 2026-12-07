import XCTest
@testable import PinPlanCore

/// Job videos: caps, export ladder, sync mapping, upload backlog and report entries (same rules as tests/video.test.ts).
final class VideoRulesTests: XCTestCase {
    func clip() -> Photo {
        var p = Photo(id: "ph1", projectId: "p1", imageId: "poster1", width: 1280, height: 720)
        VideoRules.makeVideo(&p, videoId: "vid1", mime: "video/mp4", durationSec: 42.44, bytes: 12_345_678)
        p.tags = ["Pre-wire"]
        p.markerId = "m1"
        return p
    }

    func testCaps() {
        XCTAssertNil(VideoRules.check(mime: "video/mp4", durationSec: 60, bytes: 5_000_000))
        XCTAssertNil(VideoRules.check(mime: "video/quicktime", durationSec: 120, bytes: 5_000_000))
        XCTAssertNil(VideoRules.check(mime: "video/mp4", durationSec: 121, bytes: 5_000_000))
        XCTAssertEqual(VideoRules.check(mime: "video/mp4", durationSec: 122, bytes: 5_000_000), .tooLong)
        XCTAssertNil(VideoRules.check(mime: "video/mp4", durationSec: 60, bytes: VideoRules.maxBytes))
        XCTAssertEqual(VideoRules.check(mime: "video/mp4", durationSec: 60, bytes: VideoRules.maxBytes + 1), .tooBig)
        XCTAssertEqual(VideoRules.check(mime: "video/mp4", durationSec: 60, bytes: 0), .empty)
        XCTAssertEqual(VideoRules.check(mime: "video/webm", durationSec: 60, bytes: 10), .type)
        XCTAssertEqual(VideoRules.check(mime: nil, durationSec: 60, bytes: 10), .type)
        XCTAssertEqual(VideoRules.check(mime: "video/mp4", durationSec: nil, bytes: 10), .unreadable)
        XCTAssertEqual(VideoRules.check(mime: "video/mp4", durationSec: .nan, bytes: 10), .unreadable)
        XCTAssertEqual(VideoRules.maxBytes, 52_428_800)   // the plans bucket's file_size_limit
        for m in VideoRules.mimeTypes { XCTAssertTrue(StorageTypes.plansBucketTypes.contains(m), m) }
    }

    func testExportLadder() {
        XCTAssertEqual(VideoRules.exportPresets.first, "AVAssetExportPreset1280x720")
        XCTAssertNil(VideoRules.nextPreset(after: "AVAssetExportPreset1280x720", bytes: 30_000_000))
        XCTAssertEqual(VideoRules.nextPreset(after: "AVAssetExportPreset1280x720", bytes: 60_000_000), "AVAssetExportPreset960x540")
        XCTAssertEqual(VideoRules.nextPreset(after: "AVAssetExportPresetMediumQuality", bytes: 60_000_000), "AVAssetExportPresetLowQuality")
        XCTAssertNil(VideoRules.nextPreset(after: "AVAssetExportPresetLowQuality", bytes: 60_000_000))
        XCTAssertNil(VideoRules.nextPreset(after: "AVAssetExportPresetLowQuality", bytes: 60_000_000))
    }

    func testFormatting() {
        XCTAssertEqual(VideoRules.formatDuration(0), "0:00")
        XCTAssertEqual(VideoRules.formatDuration(42.4), "0:42")
        XCTAssertEqual(VideoRules.formatDuration(119.6), "2:00")
        XCTAssertEqual(VideoRules.formatDuration(3725), "1:02:05")
        XCTAssertEqual(VideoRules.formatDuration(nil), "0:00")
        XCTAssertEqual(VideoRules.pdfNote(125), "VIDEO 2:05 · still frame shown; the clip plays on the online photo report")
    }

    func testModel() {
        let v = clip()
        XCTAssertTrue(v.isVideo)
        XCTAssertEqual(v.durationSec, 42.4)
        XCTAssertEqual(v.mediaFileId, "vid1")
        XCTAssertEqual(VideoRules.storagePath(v), "p1/vid1")
        let still = Photo(projectId: "p1", imageId: "img", width: 1, height: 1)
        XCTAssertFalse(still.isVideo)
        XCTAssertEqual(still.mediaFileId, "img")
        XCTAssertNil(VideoRules.storagePath(still))
        var bad = v
        bad.videoId = "../p2/x"
        XCTAssertNil(VideoRules.storagePath(bad))
        // Unsafe clip ids are caught like every other stored file id.
        var b = ProjectBundle(project: Project(id: "p1", clientName: "C", address: "A"))
        b.photos = [bad]
        XCTAssertEqual(b.unsafeFileIds, ["../p2/x"])
        XCTAssertEqual(VideoRules.snapshotEntry(v)?["id"] as? String, "ph1")
        XCTAssertEqual(VideoRules.snapshotEntry(v)?["durationSec"] as? Int, 42)
        XCTAssertNil(VideoRules.snapshotEntry(still))
    }

    func testSyncRoundTrip() throws {
        XCTAssertTrue(SyncMap.specs[.photos]!.columns.contains { $0.local == "videoId" && $0.remote == "video_id" })
        var b = ProjectBundle(project: Project(id: "p1", clientName: "C", address: "A"))
        b.photos = [clip(), Photo(projectId: "p1", imageId: "img2", width: 1, height: 1)]
        let state = SyncState(bundles: [b], catalog: [], products: [])
        var other = SyncState(bundles: [], catalog: [], products: [])
        var ledger = SyncLedger()
        var sent: [[String: Any]] = []
        for row in state.changes(since: SyncLedger()) {
            var r = SyncMap.toRemote(row.table, row.json)
            if row.table == .photos { sent.append(r) }
            r["synced_at"] = "2026-12-07 10:00:00+00"
            XCTAssertEqual(other.merge(row.table, remote: r, ledger: &ledger), .applied, "\(row.table)")
        }
        let remote = try XCTUnwrap(sent.first { ($0["id"] as? String) == "ph1" })
        XCTAssertEqual(remote["kind"] as? String, "video")
        XCTAssertEqual(remote["video_id"] as? String, "vid1")
        XCTAssertEqual(remote["video_mime"] as? String, "video/mp4")
        XCTAssertEqual((remote["duration_sec"] as? NSNumber)?.doubleValue, 42.4)
        XCTAssertEqual((remote["video_bytes"] as? NSNumber)?.intValue, 12_345_678)
        XCTAssertEqual(remote["image_id"] as? String, "poster1")
        // A still photo sends no video fields.
        let still = try XCTUnwrap(sent.first { ($0["id"] as? String) != "ph1" })
        XCTAssertTrue(still["video_id"] is NSNull)
        XCTAssertEqual(other.bundles["p1"]?.photos, b.photos)
        let back = try XCTUnwrap(other.bundles["p1"]?.photos.first { $0.id == "ph1" })
        XCTAssertTrue(back.isVideo)
        XCTAssertEqual(back.tags, ["Pre-wire"])
        XCTAssertEqual(back.markerId, "m1")
    }

    func testUploadBacklogCountsAVideoOnceByItsClip() {
        var b = ProjectBundle(project: Project(id: "p1", clientName: "C", address: "A"))
        b.photos = [clip(), Photo(projectId: "p1", imageId: "img2", width: 1, height: 1)]
        var ledger = SyncLedger()
        let local: Set<String> = ["poster1", "vid1", "img2"]
        XCTAssertEqual(ledger.uploadBacklog(b) { id, _ in local.contains(id) }.photos, 2)
        // Poster and photo up, clip still going: one waiting.
        ledger.uploadedImages = ["poster1", "img2"]
        XCTAssertEqual(ledger.uploadBacklog(b) { id, _ in local.contains(id) }.photos, 1)
        ledger.uploadedImages.insert("vid1")
        XCTAssertEqual(ledger.uploadBacklog(b) { id, _ in local.contains(id) }.total, 0)
    }
}
