import SwiftUI

/// Home screen (initHomeScreen() in src/village-ui.ts): continue, create or join a village.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab = 0
    @State private var name = ""
    @State private var preset = "christmas"
    @State private var password = ""
    @State private var showPassword = true
    @State private var joinCode = ""
    @State private var busy = false
    @State private var error: String?
    @State private var recent = RecentVillages.all()
    @State private var showDebug = false

    static let emoji = ["christmas": "🎄", "winter": "❄️", "spring": "🌸", "summer": "☀️", "autumn": "🍂", "halloween": "🎃"]

    @State private var form = false
    @State private var help = false

    private static func illustration(_ name: String) -> Image {
        guard let path = Bundle.main.path(forResource: name, ofType: "webp"),
              let image = UIImage(contentsOfFile: path) else { return Image(systemName: "star.fill") }
        return Image(uiImage: image)
    }
    private static let landscape = illustration("snow-day")
    private static let portrait = illustration("snow-day-tall")
    private static let logo = illustration("wordmark")

    var body: some View {
        GeometryReader { geo in
            let wide = geo.size.width > geo.size.height
            let buttonHeight: CGFloat = wide ? 44 : 52
            ZStack(alignment: .topTrailing) {
                (wide ? Self.landscape : Self.portrait).resizable().ignoresSafeArea()
                ScrollView {
                    VStack(spacing: wide ? 5 : 22) {
                        VStack(spacing: 3) {
                            Self.logo.resizable().scaledToFit()
                                .frame(width: min(420, geo.size.width * 0.74, geo.size.height * (wide ? 0.44 : 0.39)))
                                .accessibilityLabel("Sketch Village")
                                .onLongPressGesture(minimumDuration: 1.2) { showDebug = true }
                            if !wide { Text("Bring your drawings to life!")
                                .font(SV.font(20, .heavy)).foregroundStyle(Color(hex: "#103e78"))
                                .multilineTextAlignment(.center) }
                        }
                        VStack(spacing: wide ? 10 : 14) {
                            if let last = recent.first {
                                Button { Task { await model.open(last.id) } } label: {
                                    Text("▶  Continue · " + last.name).lineLimit(1).minimumScaleFactor(0.7)
                                        .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: buttonHeight)
                                }
                                .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 32))
                                .accessibilityIdentifier("play-last")
                            }
                            Button { tab = 0; form = true } label: {
                                Label("New Village", systemImage: "plus").frame(maxWidth: .infinity, minHeight: buttonHeight)
                            }.buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a41e3a"), radius: 32))
                            Button { tab = 1; form = true } label: {
                                Label("Join Village", systemImage: "person.2.fill").frame(maxWidth: .infinity, minHeight: buttonHeight)
                            }.buttonStyle(ChunkyButtonStyle(color: Color(hex: "#2579d3"), base: Color(hex: "#154a99"), radius: 32))
                        }.font(SV.font(20, .heavy)).frame(maxWidth: 320)
                    }
                    .frame(maxWidth: .infinity, alignment: .top)
                    .padding(.horizontal, 24).padding(.vertical, wide ? 4 : 40)
                }
                Button { help = true } label: {
                    Image(systemName: "questionmark").font(SV.font(20)).foregroundStyle(SV.ink).frame(width: 44, height: 44)
                }.buttonStyle(PillButtonStyle()).padding(10).accessibilityLabel("How to play")
            }
        }
        .onAppear { recent = RecentVillages.all() }
        .sheet(isPresented: $showDebug) { DebugMenu().environmentObject(model) }
        .sheet(isPresented: $form, onDismiss: { error = nil }) { villageForm }
        .alert("How to play", isPresented: $help) { Button("Got it") {} } message: {
            Text("Choose a village, then tap Draw! to sketch or the photo button to bring in a paper drawing. Tap a friend to say hello. Find all five stars on the Star Trail to earn a buddy.")
        }
    }

    private var villageForm: some View {
        ScrollView {
            VStack(spacing: 14) {
                HStack {
                    Text("Sketch Village").font(SV.font(24, .heavy)).foregroundStyle(SV.berry)
                    Spacer()
                    Button("Back") { form = false }.disabled(busy).frame(minHeight: 44)
                }
                Picker("", selection: $tab) {
                    Text("✨ New Village").tag(0)
                    Text("🔑 Join").tag(1)
                }
                .pickerStyle(.segmented)
                if tab == 0 { createForm } else { joinForm }
                if let error { Text(error).font(SV.font(14, .semibold)).foregroundStyle(SV.berry).multilineTextAlignment(.center) }
                if tab == 1 && !recent.isEmpty { recentList }
            }
            .padding(20)
            .background(SV.cream.opacity(0.96), in: RoundedRectangle(cornerRadius: 30, style: .continuous))
            .shadow(color: SV.ink.opacity(0.25), radius: 24, y: 10)
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .interactiveDismissDisabled(busy)
    }

    private var createForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Village name").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            TextField("e.g. Maple Hollow", text: $name)
                .font(SV.font(17, .medium))
                .padding(12)
                .background(.white, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(SV.ink.opacity(0.12), lineWidth: 2))
            Text("Pick a world").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                ForEach(ThemeAsset.ids, id: \.self) { id in themeCard(id) }
            }
            DisclosureGroup(isExpanded: $showPassword) {
                SecureField("Guest password (8–128 characters)", text: $password)
                    .padding(12)
                    .background(.white, in: RoundedRectangle(cornerRadius: 14))
            } label: {
                Text("🔒 Grown-ups: Private village").font(SV.font(14)).foregroundStyle(SV.ink)
            }
            .padding(12)
            .background(Color.white.opacity(0.7), in: RoundedRectangle(cornerRadius: 18))
            Text("Only this device can change village settings and remove drawings. The guest password lets others visit and draw.")
                .font(SV.font(14, .medium)).foregroundStyle(SV.ink)
            Button { create() } label: {
                HStack { if busy { ProgressView().tint(.white) }; Text("✨ Create village!").font(SV.font(19, .heavy)) }
                    .frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 20))
            .disabled(busy)
            .padding(.top, 6)
        }
    }

    private func themeCard(_ id: String) -> some View {
        let t = ThemeAsset.load(id)
        let selected = preset == id
        return Button { preset = id } label: {
            VStack(spacing: 6) {
                ZStack(alignment: .topLeading) {
                    VStack(spacing: 0) {
                        LinearGradient(colors: [Color(hex: t.skyTop), Color(hex: t.skyHorizon)], startPoint: .top, endPoint: .bottom)
                        Color(hex: t.ground).frame(height: 10)
                    }
                    Text(Self.emoji[id] ?? "").font(.system(size: 16)).padding(6)
                    HStack(spacing: 3) {
                        ForEach(Array(t.accents.prefix(3)), id: \.self) { c in
                            Circle().fill(Color(hex: c)).frame(width: 8, height: 8).overlay(Circle().stroke(.white, lineWidth: 1))
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .padding(.trailing, 6).padding(.bottom, 12)
                }
                .frame(height: 40)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                Text(t.label).font(SV.font(14)).foregroundStyle(SV.ink)
            }
            .padding(7)
            .background(.white, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(selected ? SV.pine : SV.ink.opacity(0.1), lineWidth: selected ? 3 : 2))
        }
        .buttonStyle(.plain)
    }

    private var joinForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Village code or link").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            TextField("e.g. maya-village-k3x9", text: $joinCode)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(SV.font(17, .medium))
                .padding(12)
                .background(.white, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(SV.ink.opacity(0.12), lineWidth: 2))
                .onSubmit { join() }
            Button { join() } label: {
                Text("🔑 Join village").font(SV.font(19, .heavy)).frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 20))
        }
    }

    private var recentList: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Recent villages").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            ForEach(recent) { v in
                Button { Task { await model.open(v.id) } } label: {
                    HStack {
                        Text(Self.emoji[v.preset] ?? "🏡")
                        VStack(alignment: .leading) {
                            Text(v.name).font(SV.font(15)).foregroundStyle(SV.ink)
                            Text(v.id).font(SV.font(12, .medium)).foregroundStyle(SV.inkSoft)
                        }
                        Spacer()
                        Text("Visit").font(SV.font(14)).foregroundStyle(SV.pine)
                    }
                    .padding(10)
                    .background(.white, in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func create() {
        let clean = VillageCode.cleanName(name, max: 40)
        guard !clean.isEmpty else { error = "Give your village a name first!"; return }
        guard password.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 else {
            showPassword = true
            error = "Choose a guest password with at least 8 characters."
            return
        }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let w = try await API.shared.createVillage(name: clean, theme: ThemeSettings(preset: preset), password: password.isEmpty ? nil : password)
                await model.open(w.id)
            } catch {
                self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    private func join() {
        guard let code = VillageCode.extract(joinCode) else { error = "That doesn’t look like a village code."; return }
        error = nil
        Task { await model.open(code) }
    }
}
