import Foundation
import SwiftUI
import UIKit
import UserNotifications

/// Phone banners: a client approved or declined a quote (sent by the server, src/lib/server/apns.ts). Only the office
/// (owner, admins, working alone) is asked for permission; the device token is registered with the signed-in account
/// (`register_push_device`) and removed again on sign-out. The banner's words come from Localizable.xcstrings (the
/// server sends `loc-key`s), so they are in the phone's language.
final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    static let tokenKey = "pinplan.push.token"

    /// The device token, as last given by iOS (hex).
    static var savedToken: String? { UserDefaults.standard.string(forKey: tokenKey) }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        UserDefaults.standard.set(hex, forKey: Self.tokenKey)
        Task { @MainActor in PushRouter.shared.tokenArrived(hex) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NSLog("Northpin: push registration failed: %@", error.localizedDescription)
    }

    // A banner while the app is open still shows (and the bell refreshes).
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        Task { @MainActor in PushRouter.shared.changed += 1 }
        completionHandler([.banner, .list, .sound])
    }

    // Tapping a banner opens its job.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let job = response.notification.request.content.userInfo["projectId"] as? String
        Task { @MainActor in
            PushRouter.shared.changed += 1
            if let job, !job.isEmpty { PushRouter.shared.openJob = job }
        }
        completionHandler()
    }
}

/// Where the app delegate hands things to the SwiftUI side.
@MainActor
@Observable
final class PushRouter {
    static let shared = PushRouter()
    /// A banner was tapped: the job to open.
    var openJob: String?
    /// Bumped when a banner arrives or is tapped, so the bell reloads.
    var changed = 0
    @ObservationIgnored var onToken: ((String) -> Void)?

    func tokenArrived(_ hex: String) { onToken?(hex) }

    /// Ask once (iOS remembers the answer), then register with Apple. The token comes back through the delegate.
    func enable() async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined:
            guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
        case .denied:
            return
        default:
            break
        }
        UIApplication.shared.registerForRemoteNotifications()
    }

    /// Debug builds talk to Apple's sandbox; TestFlight and App Store builds to production.
    static var sandbox: Bool {
        #if DEBUG
        return true
        #else
        return false
        #endif
    }
}

// MARK: - the bell

/// A row of `notifications` (supabase/migrations/20261218001000_approval_flow.sql): plain values, words made here.
struct AppNotification: Identifiable, Equatable {
    var id: String
    var projectId: String?
    var kind: String
    var client: String
    var number: String
    var total: Double?
    var currency: String
    var paymentMethod: String?
    var invoiceId: String?
    var readAt: String?
    var createdAt: Date?

    static func decode(_ data: Data) -> [AppNotification] {
        guard let rows = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [] }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        return rows.compactMap { r in
            guard let id = r["id"] as? String, let kind = r["kind"] as? String else { return nil }
            let p = r["params"] as? [String: Any] ?? [:]
            let str = { (k: String) in (p[k] as? String).flatMap { $0.isEmpty ? nil : $0 } }
            let created = (r["created_at"] as? String).flatMap { iso.date(from: $0) ?? plain.date(from: $0) }
            return AppNotification(
                id: id, projectId: r["project_id"] as? String, kind: kind,
                client: str("client") ?? str("signer") ?? "",
                number: str("number") ?? str("title") ?? "",
                total: (p["total"] as? NSNumber)?.doubleValue, currency: str("currency") ?? "USD",
                paymentMethod: str("paymentMethod"), invoiceId: str("invoiceId"),
                readAt: r["read_at"] as? String, createdAt: created)
        }
    }

    var declined: Bool { kind == "client_declined" }

    var title: String {
        let who = client.isEmpty ? String(localized: "The client") : client
        let what = number.isEmpty ? String(localized: "the quote") : number
        return declined ? String(localized: "\(who) declined \(what)") : String(localized: "\(who) approved \(what)")
    }

    var detail: String {
        if declined { return String(localized: "Open the job to follow up.") }
        var parts: [String] = []
        if let total { parts.append(total.formatted(.currency(code: currency))) }
        if let m = paymentMethod, let name = Self.payNames[m] { parts.append(String(localized: "Paying by \(name)")) }
        parts.append(invoiceId != nil ? String(localized: "Job approved · deposit invoice drafted to check and send") : String(localized: "Job approved"))
        return parts.joined(separator: " · ")
    }

    private static let payNames: [String: String] = [
        "zelle": "Zelle", "check": String(localized: "Check"), "wire": String(localized: "Wire / bank transfer"), "cash": String(localized: "Cash"),
    ]
}

/// The bell on the jobs list (office only): the newest client answers; tapping one opens the job.
struct NotificationsView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    var items: [AppNotification]
    var open: (String) -> Void

    var body: some View {
        List {
            if items.isEmpty {
                Text("When a client approves or declines a quote, you'll see it here.").foregroundStyle(.secondary)
            }
            ForEach(items) { n in
                Button {
                    if let job = n.projectId { dismiss(); open(job) }
                } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(n.readAt != nil ? Color.clear : (n.declined ? Color.secondary : Color.green)).frame(width: 8, height: 8).padding(.top, 6)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(n.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                            Text(n.detail).font(.caption).foregroundStyle(.secondary)
                            if let d = n.createdAt { Text(d.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(.tertiary) }
                        }
                    }
                }
            }
        }
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
}
