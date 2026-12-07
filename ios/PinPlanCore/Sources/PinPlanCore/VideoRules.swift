import Foundation

/// Job videos (pre-wire walk-throughs, cabling on record): a `Photo` of kind "video" whose image fields hold a poster
/// frame and whose clip is a file at `<project>/<videoId>` in the private "plans" bucket (50 MB per file). Same rules as
/// the web app's src/lib/video.ts.
public enum VideoRules {
    /// Longest clip: 2 minutes (the camera stops there). A little over is allowed: cameras stop at 120.x s.
    public static let maxSeconds: Double = 120
    public static let durationSlack: Double = 1.5
    /// The storage bucket's per-file limit.
    public static let maxBytes: Int = 50 * 1024 * 1024
    /// Clip types kept (what the bucket takes with their own type).
    public static let mimeTypes: [String] = ["video/mp4", "video/quicktime", "video/x-m4v"]
    /// What this app records and exports: H.264 / HEVC in MP4, which every browser and phone plays.
    public static let exportMime = "video/mp4"

    public enum Problem: String, Equatable, Sendable {
        case type, unreadable, tooLong, tooBig, empty
    }

    /// Why a clip can't be kept, or nil when it can.
    public static func check(mime: String?, durationSec: Double?, bytes: Int) -> Problem? {
        guard let m = mime, mimeTypes.contains(m.lowercased()) else { return .type }
        if bytes <= 0 { return .empty }
        if bytes > maxBytes { return .tooBig }
        guard let d = durationSec, d.isFinite, d > 0 else { return .unreadable }
        if d > maxSeconds + durationSlack { return .tooLong }
        return nil
    }

    /// Export presets to try in turn (AVAssetExportSession names, kept as text so this file has no AVFoundation):
    /// medium quality first (a 2-minute clip is well under 50 MB), then low quality if it's still too big.
    /// Sharpest first, so cable labels stay readable: 720p H.264, then 540p, then the generic presets, until the clip
    /// fits under `maxBytes`.
    public static let exportPresets: [String] = ["AVAssetExportPreset1280x720", "AVAssetExportPreset960x540",
                                                 "AVAssetExportPresetMediumQuality", "AVAssetExportPresetLowQuality"]

    /// The next preset to try after an export came out `bytes` big with `preset`; nil when it fits or nothing is left.
    public static func nextPreset(after preset: String, bytes: Int) -> String? {
        guard bytes > maxBytes, let i = exportPresets.firstIndex(of: preset), i + 1 < exportPresets.count else { return nil }
        return exportPresets[i + 1]
    }

    /// "0:42", "2:00", "1:05:09".
    public static func formatDuration(_ sec: Double?) -> String {
        let s: Int = max(0, Int(((sec ?? 0).isFinite ? (sec ?? 0) : 0).rounded()))
        let h: Int = s / 3600
        let m: Int = (s % 3600) / 60
        let r: Int = s % 60
        let rr: String = r < 10 ? "0\(r)" : "\(r)"
        if h > 0 {
            let mm: String = m < 10 ? "0\(m)" : "\(m)"
            return "\(h):\(mm):\(rr)"
        }
        return "\(m):\(rr)"
    }

    /// Storage path of a video's clip: `<project>/<videoId>` (nil for a photo, or an unsafe id).
    public static func storagePath(_ p: Photo) -> String? {
        guard p.isVideo, let v = p.videoId, SafeId.isSafe(v), SafeId.isSafe(p.projectId) else { return nil }
        return "\(p.projectId)/\(v)"
    }

    /// Turn a photo into a video: the poster stays in the image fields.
    public static func makeVideo(_ p: inout Photo, videoId: String, mime: String, durationSec: Double, bytes: Int) {
        p.kind = "video"
        p.videoId = videoId
        p.videoMime = mime
        p.durationSec = (durationSec * 10).rounded() / 10
        p.videoBytes = bytes
    }

    /// The snapshot entry a photo report link stores for a video: its photo id (never a path) and length.
    public static func snapshotEntry(_ p: Photo) -> [String: Any]? {
        guard p.isVideo else { return nil }
        let d: Int = Int((p.durationSec ?? 0).rounded())
        return ["id": p.id, "durationSec": d]
    }

    /// The line under a video's still frame in a PDF report (client-facing: English).
    public static func pdfNote(_ durationSec: Double?) -> String {
        "VIDEO \(formatDuration(durationSec)) · still frame shown; the clip plays on the online photo report"
    }
}
