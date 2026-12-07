import SwiftUI
import AVFoundation
import AVKit
import CoreLocation
import CoreTransferable
import UniformTypeIdentifiers
import PinPlanCore

// Job videos (pre-wire walk-throughs, cabling on record): recorded with the system camera or picked from the library,
// exported again as MP4 (720p first, smaller presets only if needed) so a 2-minute clip stays well under the 50 MB storage limit, kept as a
// Photo of kind "video" whose image is a poster frame. The clip uploads after everything else (CloudSync.images).
// Rules shared with the web app: PinPlanCore.VideoRules.

/// System camera in video mode: up to 2 minutes, medium quality.
struct VideoCameraPicker: UIViewControllerRepresentable {
    let onVideo: (URL) -> Void
    @Environment(\.dismiss) private var dismiss

    static var isAvailable: Bool {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return false }
        let types: [String] = UIImagePickerController.availableMediaTypes(for: .camera) ?? []
        return types.contains(UTType.movie.identifier)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let vc = UIImagePickerController()
        vc.sourceType = .camera
        vc.mediaTypes = [UTType.movie.identifier]
        vc.cameraCaptureMode = .video
        vc.videoMaximumDuration = VideoRules.maxSeconds
        // Record sharp; the export below brings the size down (720p first) so labels stay readable.
        vc.videoQuality = .typeHigh
        vc.delegate = context.coordinator
        return vc
    }
    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: VideoCameraPicker
        init(_ p: VideoCameraPicker) { parent = p }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            // The picker's file can go away once it closes: keep a copy of our own.
            if let url = info[.mediaURL] as? URL, let copy = VideoImport.temporaryCopy(of: url) { parent.onVideo(copy) }
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}

/// A clip picked from the library, copied to a temporary file (never read into memory).
struct PickedMovie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { (m: PickedMovie) in
            SentTransferredFile(m.url)
        } importing: { (received: ReceivedTransferredFile) in
            guard let copy = VideoImport.temporaryCopy(of: received.file) else { throw VideoImport.Failure.export }
            return PickedMovie(url: copy)
        }
    }
}

enum VideoImport {
    enum Failure: LocalizedError {
        case problem(VideoRules.Problem)
        case export

        var errorDescription: String? {
            switch self {
            case .problem(let p): return VideoImport.message(p)
            case .export: return String(localized: "Couldn't save this video. Try recording it again.")
            }
        }
    }

    static func message(_ p: VideoRules.Problem) -> String {
        switch p {
        case .type: return String(localized: "Only MP4 and MOV videos can be added.")
        case .unreadable: return String(localized: "This video can't be read. Record it again.")
        case .tooLong: return String(localized: "Videos can be at most 2 minutes long. Trim it or record a shorter clip.")
        case .tooBig: return String(localized: "This video is still over 50 MB at the lowest quality. Record a shorter clip.")
        case .empty: return String(localized: "This video is empty.")
        }
    }

    /// A copy in the temporary folder, keeping the extension (AVFoundation goes by it).
    static func temporaryCopy(of url: URL) -> URL? {
        let ext: String = url.pathExtension.isEmpty ? "mov" : url.pathExtension
        let dest: URL = FileManager.default.temporaryDirectory.appendingPathComponent("clip-\(UUID().uuidString).\(ext)")
        do { try FileManager.default.copyItem(at: url, to: dest) } catch { return nil }
        return dest
    }

    private static func fileSize(_ url: URL) -> Int {
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attrs?[.size] as? NSNumber)?.intValue ?? 0
    }

    /// Export as MP4 with `preset` into a new temporary file.
    private static func export(_ asset: AVURLAsset, preset: String) async throws -> URL {
        guard let session = AVAssetExportSession(asset: asset, presetName: preset) else { throw Failure.export }
        let dest: URL = FileManager.default.temporaryDirectory.appendingPathComponent("export-\(UUID().uuidString).mp4")
        // Setting a type the session can't write raises an exception (a crash), so check first.
        guard session.supportedFileTypes.contains(.mp4) else { throw Failure.export }
        session.outputURL = dest
        session.outputFileType = .mp4
        session.shouldOptimizeForNetworkUse = true
        await session.export()
        guard session.status == .completed else {
            try? FileManager.default.removeItem(at: dest)
            throw Failure.export
        }
        return dest
    }

    /// A frame a moment in (the very first one is often black), upright, at most 1280 px.
    private static func poster(_ asset: AVURLAsset, seconds: Double) async throws -> UIImage {
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 1280, height: 1280)
        let at: CMTime = CMTime(seconds: min(0.5, seconds / 2), preferredTimescale: 600)
        let result = try await gen.image(at: at)
        return UIImage(cgImage: result.image)
    }

    /// When the clip was recorded (library clips keep theirs), else now.
    private static func recordedAt(_ asset: AVURLAsset) async -> String {
        guard let item = try? await asset.load(.creationDate), let date = try? await item.load(.dateValue) else { return isoNow() }
        return PhotoImport.isoString(date)
    }

    /// Check, export, make the poster and store both; returns the new Photo (kind video). The source file is removed.
    static func make(source: URL, projectId: String, author: String, location: CLLocation?, store: Store) async throws -> Photo {
        defer { try? FileManager.default.removeItem(at: source) }
        let asset = AVURLAsset(url: source)
        let duration: CMTime = try await asset.load(.duration)
        let seconds: Double = CMTimeGetSeconds(duration)
        if let p = VideoRules.check(mime: VideoRules.exportMime, durationSec: seconds, bytes: 1) { throw Failure.problem(p) }
        var preset: String = VideoRules.exportPresets[0]
        var file: URL = try await export(asset, preset: preset)
        var bytes: Int = fileSize(file)
        while let next = VideoRules.nextPreset(after: preset, bytes: bytes) {
            try? FileManager.default.removeItem(at: file)
            preset = next
            file = try await export(asset, preset: preset)
            bytes = fileSize(file)
        }
        if let p = VideoRules.check(mime: VideoRules.exportMime, durationSec: seconds, bytes: bytes) {
            try? FileManager.default.removeItem(at: file)
            throw Failure.problem(p)
        }
        let frame: UIImage = try await poster(asset, seconds: seconds)
        guard let jpeg = frame.jpegData(compressionQuality: 0.85), let imageId = store.saveImageData(jpeg, image: frame) else {
            try? FileManager.default.removeItem(at: file)
            throw Failure.export
        }
        guard let videoId = store.saveVideo(movingFrom: file) else {
            try? FileManager.default.removeItem(at: file)
            throw Failure.export
        }
        let takenAt: String = await recordedAt(asset)
        var p = Photo(projectId: projectId, imageId: imageId, width: frame.size.width, height: frame.size.height, takenAt: takenAt, takenBy: author,
                      lat: location?.coordinate.latitude, lng: location?.coordinate.longitude)
        VideoRules.makeVideo(&p, videoId: videoId, mime: VideoRules.exportMime, durationSec: seconds, bytes: bytes)
        return p
    }
}

/// Play button and length on a video's tile.
struct VideoBadge: View {
    let photo: Photo
    var body: some View {
        ZStack(alignment: .topTrailing) {
            Image(systemName: "play.circle.fill")
                .font(.title)
                .foregroundStyle(Color.white)
                .shadow(radius: 3)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Text(VideoRules.formatDuration(photo.durationSec))
                .font(.caption2.weight(.semibold).monospacedDigit())
                .foregroundStyle(Color.white)
                .padding(.horizontal, 5).padding(.vertical, 2)
                .background(Color.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 4))
                .padding(5)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// A job video in the viewer: the clip on this device (works offline), else a short-lived cloud address. A clip that
/// isn't in the cloud yet (still uploading from the phone that recorded it) or can't be reached shows its poster and why.
struct VideoClipView: View {
    @Environment(AppModel.self) private var app
    let photo: Photo
    @State private var player: AVPlayer?
    @State private var note: String?
    @State private var poster: UIImage?

    var body: some View {
        ZStack {
            Color.black
            if let player {
                VideoPlayer(player: player)
            } else {
                if let poster { Image(uiImage: poster).resizable().scaledToFit().opacity(0.6) }
                if let note {
                    Text(note)
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Color.white)
                        .padding(12)
                        .background(Color.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 10))
                        .padding()
                } else {
                    ProgressView().tint(.white)
                }
            }
        }
        .task(id: photo.id) { await load() }
        .onDisappear { player?.pause() }
    }

    private func load() async {
        poster = app.store.image(photo.imageId)
        guard let vid = photo.videoId else { return }
        if app.store.hasVideo(vid) {
            player = AVPlayer(url: app.store.videoURL(vid))
            return
        }
        guard app.cloud.signedIn, let path = VideoRules.storagePath(photo) else {
            note = String(localized: "This video is on the device that recorded it. Sign in to cloud sync to play it here.")
            return
        }
        do {
            let url: URL = try await app.cloud.videoURL(path: path)
            player = AVPlayer(url: url)
        } catch let e as SupabaseClient.Failure where e.status == 0 {
            note = String(localized: "You're offline. Videos recorded on another device play when you're back online.")
        } catch is URLError {
            note = String(localized: "You're offline. Videos recorded on another device play when you're back online.")
        } catch {
            note = String(localized: "This video is still uploading from the device that recorded it. Try again later.")
        }
    }
}
