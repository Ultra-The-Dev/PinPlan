import SwiftUI
import PinPlanCore

/// "Do you test cables and devices?" Yes = the full install steps (pre-wired → installed → tested); No = wired only:
/// one step, Wired, for devices, LED runs and cable runs. A company setting, same as the website's Settings › Install
/// progress (company section "installSteps", synced by CloudSync).
struct InstallStepsPicker: View {
    @AppStorage(InstallSettings.stepsKey) private var raw = "full"

    var body: some View {
        Picker("Do you test cables and devices after they're run?", selection: Binding(
            get: { InstallProgress.mode(raw) },
            set: { InstallSettings.steps = $0 }
        )) {
            Text("Yes, we test").tag(InstallProgress.InstallMode.full)
            Text("No, wired only").tag(InstallProgress.InstallMode.wired)
        }
        .pickerStyle(.inline)
    }
}

/// Settings › Install progress (office).
struct InstallSettingsView: View {
    @AppStorage(InstallSettings.stepsKey) private var raw = "full"
    @State private var photoRequired = InstallSettings.photoRequired

    var body: some View {
        let mode = InstallProgress.mode(raw)
        Form {
            Section {
                InstallStepsPicker()
            } footer: {
                Text(mode == .wired
                     ? "One step: Wired. Done as soon as it's checked off."
                     : "Pre-wired → Installed → Tested. Done when tested.")
            }
            Section {
                ForEach(mode == .wired ? [InstallStatus.roughed, .verified, .issue] : [.roughed, .installed, .tested, .verified, .issue], id: \.self) { s in
                    Toggle(isOn: Binding(get: { photoRequired.contains(s) }, set: { on in
                        photoRequired = on ? photoRequired + [s] : photoRequired.filter { $0 != s }
                        InstallSettings.photoRequired = photoRequired
                    })) { Text("Photo required for \(tr(InstallProgress.label(s, mode: mode), context: "Install").lowercased())") }
                }
            } footer: {
                Text("Technicians take a photo before they can mark a device with these statuses.")
            }
        }
        .navigationTitle("Install progress")
    }
}
