import SwiftUI
import PhotosUI
import PinPlanCore

/// Settings, grouped by what you're doing: your account and team, then business details, pricing and wire.
/// Connection details (server address, access code, cloud project) live under More › Advanced.
struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    #if DEBUG
    // Screenshot/automation hook: `--server` opens the Advanced page directly.
    @State private var openServer = ProcessInfo.processInfo.arguments.contains("--server")
    // Screenshot hook: `--delete-account` opens the Delete account screen.
    @State private var openDelete = ProcessInfo.processInfo.arguments.contains("--delete-account")
    #else
    @State private var openServer = false
    @State private var openDelete = false
    #endif

    var body: some View {
        @Bindable var app = app
        SentenceForm {
            Section {
                NavigationLink { CloudSyncView() } label: {
                    LabeledContent {
                        Text(app.cloud.signedIn ? (app.cloud.session?.email ?? String(localized: "On")) : String(localized: "Sign in"))
                    } label: { Label("Account and cloud sync", systemImage: "arrow.triangle.2.circlepath.icloud") }
                }
            } footer: {
                Text("Sign in to keep jobs in step between iPhone, iPad and the web app. Password reset and account deletion are here too.")
            }
            Section {
                NavigationLink { TeamView() } label: {
                    LabeledContent {
                        Text(teamSummary)
                    } label: { Label("Team", systemImage: "person.2") }
                }
            } footer: {
                Text(app.cloud.role == .tech
                     ? "You're a technician on this team: field work on every job. Prices, estimates and proposals stay with the office."
                     : "Give your office staff and technicians their own sign-in. Technicians don't see prices.")
            }
            Section {
                NavigationLink { TradeSettingsView() } label: {
                    LabeledContent {
                        Text(app.trades.map { tr(Trades.pack($0).short) }.joined(separator: " + "))
                    } label: { Label("Trades", systemImage: "wrench.and.screwdriver") }
                }
                NavigationLink { BusinessSettingsView() } label: {
                    LabeledContent {
                        Text(app.settings.business.name.isEmpty ? String(localized: "Add your details") : app.settings.business.name)
                    } label: { Label("Your business", systemImage: "building.2") }
                }
                if app.cloud.can(.prices) {
                    NavigationLink { PricingSettingsView() } label: {
                        LabeledContent {
                            Text("\(app.settings.pricing.markupPct.clean)% markup · \(app.settings.pricing.taxPct.pctText)% tax")
                        } label: { Label("Pricing", systemImage: "dollarsign.circle") }
                    }
                }
                NavigationLink { WireSettingsView() } label: {
                    LabeledContent {
                        Text("+\(app.settings.pricing.wireSlackPct.clean)% slack")
                    } label: { Label("Wire and home runs", systemImage: "cable.connector") }
                }
                if InstallProgress.canSet(app.cloud.role, .verified) {
                    NavigationLink { InstallSettingsView() } label: {
                        LabeledContent {
                            Text(InstallSettings.steps == .wired ? String(localized: "Wired only") : String(localized: "With testing"))
                        } label: { Label("Install progress", systemImage: "checkmark.circle") }
                    }
                }
                NavigationLink { ChecklistTemplatesView() } label: {
                    LabeledContent {
                        Text(app.checklistTemplates.isEmpty ? "Built-in only" : "\(app.checklistTemplates.count) saved")
                    } label: { Label("Checklist templates", systemImage: "checklist") }
                }
                if app.cloud.can(.prices) && app.cloud.signedIn {
                    NavigationLink { QuoteSettingsView() } label: { Label("Quotes: deposit and validity", systemImage: "doc.text") }
                }
                if app.cloud.can(.prices) {
                    NavigationLink { BillduSettingsView() } label: { Label("Billdu", systemImage: "paperplane") }
                }
            }
            Section {
                NavigationLink { ServerSetupView() } label: {
                    LabeledContent {
                        Text(app.settings.usesBuiltInServer ? "" : "Custom")
                    } label: { Label("Advanced", systemImage: "gearshape.2") }
                }
            } header: {
                Text("More").textCase(nil)
            } footer: {
                Text("Connection details. You only need these if your company runs its own copy of Northpin.")
            }
            AboutSection()
        }
        .navigationTitle("Settings")
        .navigationDestination(isPresented: $openServer) { ServerSetupView() }
        .navigationDestination(isPresented: $openDelete) { DeleteAccountView() }
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { app.saveSettings(); dismiss() } } }
        .onDisappear { app.saveSettings() }
    }

    private var teamSummary: String {
        if let t = app.cloud.team?.team, let r = app.cloud.teamRole { return "\(t.name.isEmpty ? String(localized: "Team") : t.name) · \(tr(r.short))" }
        return app.cloud.signedIn ? String(localized: "Working alone") : String(localized: "Off")
    }
}

/// Settings › Billdu: is the company's Billdu connected, and what Send to Billdu creates first. The keys themselves
/// are entered on the web (they never come to this device).
struct BillduSettingsView: View {
    @Environment(AppModel.self) private var app
    @State private var status: APIClient.BillduStatus?
    @State private var problem: String?
    @State private var checking = false

    var body: some View {
        @Bindable var app = app
        SentenceForm {
            Section {
                if checking && status == nil {
                    HStack { Text("Checking…").foregroundStyle(.secondary); Spacer(); ProgressView() }
                } else if let s = status {
                    StatusRow(title: s.configured ? String(localized: "Connected") : String(localized: "Not connected"), ok: s.configured,
                              detail: s.configured ? s.teamName.map { String(localized: "For \($0)") } : String(localized: "An owner or admin connects Billdu in Northpin on the web, under Settings › Billdu."))
                } else if let problem {
                    Text(problem).font(.callout).foregroundStyle(.secondary)
                } else if !app.cloud.signedIn {
                    Text("Sign in to see your company's Billdu connection.").font(.callout).foregroundStyle(.secondary)
                }
            } header: {
                Text("Connection").textCase(nil)
            } footer: {
                Text("Your company's Billdu keys stay on the Northpin server and never come to this device.")
            }
            Section {
                Picker("First document", selection: $app.settings.billduDocType) {
                    Text("Estimate").tag("estimate"); Text("Order").tag("order"); Text("Invoice").tag("invoice")
                }
            } footer: { Text("What Send to Billdu creates the first time for a job") }
        }
        .navigationTitle("Billdu")
        .task { await check() }
        .refreshable { await check() }
        .onDisappear { app.saveSettings() }
    }

    private func check() async {
        guard let api = APIClient(settings: app.settings) else { problem = String(localized: "This copy of Northpin isn't connected yet."); return }
        guard app.cloud.signedIn || !app.settings.accessCode.isEmpty else { status = nil; problem = nil; return }
        checking = true
        defer { checking = false }
        do {
            status = try await api.billduStatus()
            problem = nil
        } catch {
            status = nil
            problem = (error as? LocalizedError)?.errorDescription ?? String(localized: "Couldn't check Billdu. Try again in a moment.")
        }
    }
}

/// The company's saved checklist templates: rename or delete. New ones come from a job's checklist ("Save as template").
struct ChecklistTemplatesView: View {
    @Environment(AppModel.self) private var app
    @State private var renaming: ChecklistTemplate?
    @State private var newName = ""

    var body: some View {
        let mine: [ChecklistTemplate] = app.checklistTemplates.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        SentenceList {
            Section {
                if mine.isEmpty {
                    Text("No saved templates yet. Open a job’s checklist, set it up the way your crew works, then tap the bookmark to save it as a template.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                ForEach(mine) { t in
                    NavigationLink {
                        ChecklistTemplatePreview(template: t)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(t.name)
                            Text(summary(t)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .swipeActions {
                        Button("Delete", role: .destructive) { delete(t) }
                        Button("Rename") { newName = t.name; renaming = t }
                    }
                    .contextMenu {
                        Button { newName = t.name; renaming = t } label: { Label("Rename…", systemImage: "pencil") }
                        Button(role: .destructive) { delete(t) } label: { Label("Delete", systemImage: "trash") }
                    }
                }
            } header: {
                SentenceHeader(title: String(localized: "Your templates"))
            } footer: {
                Text("They show first under New checklist on every job. Checklists already started from a template stay as they are.")
            }
            Section(sentence: String(localized: "Built in")) {
                ForEach(FieldDocs.templates) { t in
                    LabeledContent(t.name) { Text("\(t.items.count) items") }
                }
            }
        }
        .navigationTitle("Checklist templates")
        .alert("Rename template", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Save") {
                if let t = renaming { app.updateChecklistTemplates { FieldDocs.renameTemplate($0, id: t.id, name: newName) } }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
    }

    private func summary(_ t: ChecklistTemplate) -> String {
        let photos = t.items.filter { $0.requiresPhoto == true }.count
        let items = String(localized: "\(t.items.count) items")
        return photos > 0 ? String(localized: "\(items) · \(photos) need a photo") : items
    }

    private func delete(_ t: ChecklistTemplate) {
        app.updateChecklistTemplates { FieldDocs.removeTemplate($0, id: t.id) }
    }
}

/// Read-only list of a saved template's items.
struct ChecklistTemplatePreview: View {
    let template: ChecklistTemplate
    var body: some View {
        List {
            ForEach(Array(template.items.enumerated()), id: \.offset) { _, item in
                HStack {
                    Text(item.text)
                    Spacer()
                    if item.requiresPhoto == true { Image(systemName: "camera.badge.ellipsis").foregroundStyle(Color.accentColor).accessibilityLabel("Photo required") }
                }
            }
        }
        .navigationTitle(template.name)
    }
}

struct BusinessSettingsView: View {
    @Environment(AppModel.self) private var app
    @State private var logoItem: PhotosPickerItem?
    @State private var logoError: String?
    var body: some View {
        @Bindable var app = app
        SentenceForm {
            Section {
                HStack(spacing: 16) {
                    LogoPreview(dataURL: app.settings.business.logo)
                        .frame(width: 176, height: 80)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.25)))
                    VStack(alignment: .leading, spacing: 10) {
                        PhotosPicker(selection: $logoItem, matching: .images) {
                            Label((app.settings.business.logo ?? "").isEmpty ? "Upload logo" : "Replace logo", systemImage: "photo")
                        }
                        if !(app.settings.business.logo ?? "").isEmpty {
                            Button("Remove logo", role: .destructive) { app.settings.business.logo = nil }
                        }
                    }
                }
                .padding(.vertical, 4)
                if let logoError { Text(logoError).font(.footnote).foregroundStyle(.red) }
            } footer: { Text("On quotes, invoices, proposals and client links. Any size: it's scaled to fit, never stretched.") }
            .onChange(of: logoItem) { _, item in
                guard let item else { return }
                Task {
                    let data = try? await item.loadTransferable(type: Data.self)
                    if let data, let url = LogoImage.dataURL(from: data) {
                        app.settings.business.logo = url
                        logoError = nil
                    } else {
                        logoError = String(localized: "That image couldn't be read. Try a PNG or JPG.")
                    }
                    logoItem = nil
                }
            }
            Section {
                TextField("Business name", text: $app.settings.business.name)
                TextField("Address", text: $app.settings.business.address)
                TextField("Phone", text: $app.settings.business.phone).keyboardType(.phonePad)
                TextField("Email", text: $app.settings.business.email).keyboardType(.emailAddress).textInputAutocapitalization(.never)
                TextField("Website", text: $app.settings.business.website).textInputAutocapitalization(.never)
                TextField("Tagline", text: Binding(get: { app.settings.business.tagline ?? "" }, set: { app.settings.business.tagline = $0 }))
                TextField("Service area", text: Binding(get: { app.settings.business.serviceArea ?? "" }, set: { app.settings.business.serviceArea = $0 }))
            } footer: { Text("Shown at the top of every client estimate") }
            Section(sentence: String(localized: "Estimate terms")) {
                TextField("Terms", text: $app.settings.business.estimateTerms, axis: .vertical).lineLimit(3...8)
            }
        }
        .navigationTitle("Your business")
        .onDisappear { app.saveSettings() }
    }
}

struct PricingSettingsView: View {
    @Environment(AppModel.self) private var app
    var body: some View {
        @Bindable var app = app
        SentenceForm {
            Section {
                LabeledContent("Markup on materials %") { DoubleField(value: $app.settings.pricing.markupPct) }
                LabeledContent("Sales tax %") { DoubleField(value: $app.settings.pricing.taxPct) }
                Toggle("Charge sales tax on labor", isOn: Binding(get: { app.settings.pricing.taxesLabor }, set: { app.settings.pricing.taxLabor = $0 ? nil : false }))
                LabeledContent("Currency") { TextField("USD", text: $app.settings.pricing.currency).multilineTextAlignment(.trailing).textInputAutocapitalization(.characters) }
            } footer: { Text("New jobs start with these; each job can change them on its Estimate tab") }
            Section {
                Picker("Labor", selection: $app.settings.pricing.laborMode) {
                    Text("Included in device price").tag(LaborMode.combined)
                    Text("Separate labor lines").tag(LaborMode.separate)
                }
                Toggle("Include optional items in totals by default", isOn: $app.settings.pricing.includeTentative)
            }
            Section {
                NavigationLink("Device prices") { CatalogView() }
                NavigationLink("Products (brands and models)") { ProductLibraryView() }
            } footer: { Text("Device types carry a default price; products carry the price of a specific brand and model") }
        }
        .navigationTitle("Pricing")
        .onDisappear { app.saveSettings() }
    }
}

struct WireSettingsView: View {
    @Environment(AppModel.self) private var app
    var body: some View {
        @Bindable var app = app
        SentenceForm {
            Section {
                LabeledContent("Slack and service loop %") { DoubleField(value: $app.settings.pricing.wireSlackPct) }
                LabeledContent("Extra ft per home run") { DoubleField(value: $app.settings.pricing.wireDropFt) }
                LabeledContent("Floor-to-floor height ft") { DoubleField(value: $app.settings.pricing.floorHeightFt) }
            } footer: { Text("Home-run length is the path to the closet, plus floor heights, slack and the extra per run") }
            if app.cloud.can(.prices) {
                Section(sentence: String(localized: "Price per foot")) {
                    ForEach(Trades.wireTypes(for: app.trades), id: \.self) { w in
                        LabeledContent(w) {
                            DoubleField(value: Binding(get: { app.settings.pricing.wirePrices[w] ?? 0 }, set: { app.settings.pricing.wirePrices[w] = $0 }))
                        }
                    }
                }
            }
        }
        .navigationTitle("Wire and home runs")
        .onDisappear { app.saveSettings() }
    }
}

/// Settings › More › Advanced: where this copy of Northpin connects (the server address, an access code for a
/// self-hosted server, and the cloud project for sign-in), with a connection check. Most people never open it:
/// the app ships with its server built in.
struct ServerSetupView: View {
    @Environment(AppModel.self) private var app
    @State private var checking = false
    @State private var health: APIClient.Health?
    @State private var problem: String?
    @State private var manualURL = ""
    @State private var manualKey = ""
    @State private var showManual = false
    @State private var cloudProblem: String?
    /// The address being typed; it takes effect with Save (never keystroke by keystroke).
    @State private var draftURL = ""
    /// A new address waiting for "this signs you out" / "use my sign-in with it" to be confirmed.
    @State private var pendingURL: String?
    @State private var confirmTrust = false

    var body: some View {
        @Bindable var app = app
        let builtIn = AppSettings.builtInServerURL
        let current = app.settings.serverURL.trimmingCharacters(in: .whitespaces)
        let draft = draftURL.trimmingCharacters(in: .whitespaces)
        SentenceForm {
            Section {
                TextField(builtIn.isEmpty ? "your-server.example.com" : builtIn, text: $draftURL)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit { save(draft) }
                if draft != current {
                    Button("Save address") { save(draft) }
                        .disabled(draft.isEmpty)
                }
                SecureField("Access code (self-hosted only)", text: $app.settings.accessCode)
                if !builtIn.isEmpty && !app.settings.usesBuiltInServer {
                    Button("Use the standard Northpin server") {
                        app.settings.accessCode = ""
                        save(builtIn)
                    }
                }
                if !current.isEmpty && APIClient(settings: app.settings) != nil && !APIClient.mayCarrySession(current) {
                    Button("Use my sign-in with this server…") { confirmTrust = true }
                }
            } header: { Text("Server").textCase(nil) } footer: {
                Text(serverFooter(current: current))
            }
            Section {
                Button {
                    Task { await check() }
                } label: {
                    HStack {
                        Text(checking ? "Checking…" : "Check connection")
                        Spacer()
                        if checking { ProgressView() }
                    }
                }
                .disabled(checking || current.isEmpty)
                if let problem { Text(problem).font(.callout).foregroundStyle(.red) }
                if let h = health {
                    StatusRow(title: String(localized: "Northpin found"), ok: true, detail: nil)
                    StatusRow(title: app.cloud.signedIn ? String(localized: "Your sign-in is accepted") : String(localized: "Access accepted"), ok: h.authorized,
                              detail: h.authorized ? nil : (app.cloud.signedIn ? String(localized: "Sign out and sign in again.") : String(localized: "Sign in, or check the access code.")))
                }
            }
            Section {
                if let c = app.cloud.config {
                    LabeledContent("Project", value: URL(string: c.url)?.host() ?? c.url)
                    if !app.cloud.signedIn {
                        Button("Use a different cloud project") { app.cloud.setConfig(url: "", anonKey: "") }
                    }
                } else {
                    Button("Get cloud settings from the server") { Task { await connect() } }
                        .disabled(APIClient(settings: app.settings) == nil)
                    DisclosureGroup("Enter them by hand", isExpanded: $showManual) {
                        TextField("https://xxxx.supabase.co", text: $manualURL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Public key", text: $manualKey).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Save") {
                            cloudProblem = app.cloud.setConfig(url: manualURL, anonKey: manualKey) ? nil : String(localized: "Use the project's https:// address.")
                        }
                        .disabled(manualURL.isEmpty || manualKey.isEmpty)
                    }
                }
                if let cloudProblem { Text(cloudProblem).font(.callout).foregroundStyle(.red) }
            } header: {
                Text("Cloud project").textCase(nil)
            } footer: {
                Text(app.cloud.signedIn ? "Sign out to switch to a different cloud project." : "Where accounts and synced jobs live. Filled in from the server automatically.")
            }
        }
        .navigationTitle("Advanced")
        .onAppear { draftURL = app.settings.serverURL }
        .onDisappear { app.saveSettings() }
        .animation(.easeOut(duration: 0.2), value: health?.authorized)
        .confirmationDialog("Change the server?", isPresented: Binding(get: { pendingURL != nil }, set: { if !$0 { pendingURL = nil } }), titleVisibility: .visible) {
            Button("Change and sign out", role: .destructive) {
                if let u = pendingURL { apply(u, signOut: true) }
                pendingURL = nil
            }
            Button("Cancel", role: .cancel) { draftURL = app.settings.serverURL; pendingURL = nil }
        } message: {
            Text("You're signed in. Changing the server signs you out; jobs stay on this device, hidden until you sign in again.")
        }
        .confirmationDialog("Use your sign-in with \(CloudEndpoint.host(current))?", isPresented: $confirmTrust, titleVisibility: .visible) {
            Button("Use my sign-in with this server") { APIClient.trust(current); health = nil }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Only do this if your company runs this copy of Northpin. The server will act as you: it can read and change your jobs.")
        }
    }

    private func serverFooter(current: String) -> String {
        var s = String(localized: "Only change this if your company runs its own copy of Northpin. The address must start with https://. The access code is only for a copy without sign-in; when you're signed in, your account is used instead.")
        if !current.isEmpty && APIClient(settings: app.settings) != nil && !APIClient.mayCarrySession(current) {
            s += " " + String(localized: "Your sign-in isn't sent to this server until you choose to use it here.")
        }
        return s
    }

    /// Take a new server address: https only (http in debug builds). Signed in, changing the server signs out first.
    private func save(_ raw: String) {
        let u = raw.trimmingCharacters(in: .whitespaces)
        problem = nil
        guard u != app.settings.serverURL.trimmingCharacters(in: .whitespaces) else { return }
        guard !u.isEmpty, APIClient.url(u) != nil else {
            problem = String(localized: "Use the server's https:// address.")
            return
        }
        if app.cloud.signedIn && CloudEndpoint.host(u) != CloudEndpoint.host(app.settings.serverURL) {
            pendingURL = u
            return
        }
        apply(u, signOut: false)
    }

    private func apply(_ u: String, signOut: Bool) {
        if signOut { app.cloud.signOutKeepingData() }
        app.settings.serverURL = u
        draftURL = u
        health = nil; problem = nil
        app.saveSettings()
    }

    private func check() async {
        app.saveSettings()
        problem = nil
        health = nil
        guard let api = APIClient(settings: app.settings) else { problem = String(localized: "Enter the server's https:// address first"); return }
        checking = true
        defer { checking = false }
        do { health = try await api.health() } catch {
            problem = (error as? APIClient.APIError)?.message ?? String(localized: "Couldn't reach the server. Check the address and your connection.")
        }
    }

    private func connect() async {
        app.saveSettings()
        cloudProblem = await app.cloud.connectIfNeeded(settings: app.settings)
    }
}

private struct StatusRow: View {
    let title: String
    let ok: Bool
    let detail: String?
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .foregroundStyle(ok ? .green : .orange)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }
}

/// The company's usual deposit and quote validity, shared with the web's Settings › Quotes & invoices. New client links
/// start from these. Saved for the whole company (owner and admins); saved when leaving the page too.
struct QuoteSettingsView: View {
    @Environment(AppModel.self) private var app
    @State private var loaded: QuoteDefaults?
    @State private var deposit = 0.0
    @State private var days = 0.0
    @State private var status: String?
    @State private var saving = false
    @State private var unreadable = false

    private var edited: QuoteDefaults { QuoteDefaults(depositPct: deposit, validDays: Int(min(3650, max(0, days.isFinite ? days : 0)).rounded())) }

    var body: some View {
        SentenceForm {
            if unreadable {
                Section {
                    Text("Couldn't read your company's quote settings. Check the connection and open this page again.").foregroundStyle(.secondary)
                }
            } else if loaded == nil {
                Section { ProgressView() }
            } else {
                Section {
                    LabeledContent("Deposit on quotes (%)") { DoubleField(value: $deposit) }
                    LabeledContent("Quotes valid for (days)") { DoubleField(value: $days) }
                } footer: { Text("For the whole company, on the web too. 0 = no deposit / no expiry. A client link can still change them for one client.") }
                Section {
                    Button { Task { await save() } } label: { Text(saving ? String(localized: "Saving…") : String(localized: "Save")) }
                        .disabled(saving || edited == loaded)
                    if let status { Text(status).font(.callout).foregroundStyle(.secondary) }
                }
            }
        }
        .navigationTitle("Quotes")
        .task {
            guard let d = await app.cloud.quoteDefaults() else { unreadable = true; return }
            loaded = d
            deposit = d.depositPct
            days = Double(d.validDays)
        }
        .onDisappear { if loaded != nil, edited != loaded { Task { await save() } } }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let d = edited
        do {
            try await app.cloud.saveQuoteDefaults(d)
            loaded = d
            status = String(localized: "Saved for your company")
        } catch {
            status = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }
}

struct DoubleField: View {
    @Binding var value: Double
    var body: some View {
        // Saves as you type (the number pad has no Return key).
        // Three decimals at most (NYC's 8.875% stays exact), shown and kept the same way.
        CommitField(title: "", value: value.pctText, prompt: "0", keyboard: .decimalPad) { s in
            value = ((Double(s.replacingOccurrences(of: ",", with: ".")) ?? 0) * 1000).rounded() / 1000
        }
            .multilineTextAlignment(.trailing).frame(maxWidth: 120)
    }
}

/// Shown where a feature needs the server: says why, and opens the setup page right there.
struct ServerSetupPrompt: View {
    let feature: String
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(feature) needs a connection to Northpin").font(.subheadline.weight(.medium))
            Button("Connection settings") { open = true }.buttonStyle(.bordered)
        }
        .padding(.vertical, 4)
        .sheet(isPresented: $open) {
            NavigationStack {
                ServerSetupView()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { open = false } } }
            }
        }
    }
}

/// The company logo as the web app stores it: a PNG data URL, at most 800 px on its longer side (proposals and PDFs
/// carry it with them; same as SettingsForm.tsx).
enum LogoImage {
    static func dataURL(from data: Data) -> String? {
        guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let k = min(1, 800 / max(image.size.width, image.size.height))
        let size = CGSize(width: (image.size.width * k).rounded(), height: (image.size.height * k).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let png = UIGraphicsImageRenderer(size: size, format: format).pngData { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return "data:image/png;base64," + png.base64EncodedString()
    }

    static func image(from dataURL: String?) -> UIImage? {
        guard let s = dataURL, let comma = s.firstIndex(of: ","), s.hasPrefix("data:image/") else { return nil }
        return Data(base64Encoded: String(s[s.index(after: comma)...])).flatMap(UIImage.init(data:))
    }
}

private struct LogoPreview: View {
    let dataURL: String?
    var body: some View {
        if let img = LogoImage.image(from: dataURL) {
            Image(uiImage: img).resizable().scaledToFit().padding(8).accessibilityLabel("Logo")
        } else if let s = dataURL, let url = URL(string: s), s.hasPrefix("http") {
            AsyncImage(url: url) { $0.resizable().scaledToFit() } placeholder: { ProgressView() }.padding(8).accessibilityLabel("Logo")
        } else {
            Text("No logo").font(.caption).foregroundStyle(.secondary)
        }
    }
}
