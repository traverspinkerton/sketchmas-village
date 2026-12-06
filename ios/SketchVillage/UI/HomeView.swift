import SwiftUI

/// Home screen (initHomeScreen() in src/village-ui.ts): continue, create or join a village.
struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab = 0
    @State private var name = ""
    @State private var preset = "christmas"
    @State private var password = ""
    @State private var showPassword = false
    @State private var joinCode = ""
    @State private var busy = false
    @State private var error: String?
    @State private var recent = RecentVillages.all()
    @State private var showDebug = false

    static let emoji = ["christmas": "🎄", "winter": "❄️", "spring": "🌸", "summer": "☀️", "autumn": "🍂", "halloween": "🎃"]

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                header
                if let last = recent.first { lastVillage(last) }
                Picker("", selection: $tab) {
                    Text("✨ New Village").tag(0)
                    Text("🔑 Join").tag(1)
                }
                .pickerStyle(.segmented)
                if tab == 0 { createForm } else { joinForm }
                if let error { Text(error).font(SV.font(14, .semibold)).foregroundStyle(SV.berry).multilineTextAlignment(.center) }
                if recent.count > 1 { recentList }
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
        .onAppear { recent = RecentVillages.all() }
        .sheet(isPresented: $showDebug) { DebugMenu().environmentObject(model) }
    }

    private var header: some View {
        VStack(spacing: 6) {
            ZStack {
                Circle().fill(LinearGradient(colors: [Color(hex: "#dff1ff"), Color(hex: "#bfe0ff")], startPoint: .top, endPoint: .bottom))
                    .frame(width: 66, height: 66)
                    .overlay(Circle().stroke(.white, lineWidth: 3))
                Text("🎄").font(.system(size: 34))
            }
            .onLongPressGesture(minimumDuration: 1.2) { showDebug = true }
            Text("Sketch Village").font(SV.font(30, .heavy)).foregroundStyle(SV.berry)
            Text("🖍️ Draw on paper • 📷 Snap a photo • 🐧 Play in 3D!")
                .font(SV.font(15, .medium)).foregroundStyle(SV.ink).multilineTextAlignment(.center)
        }
    }

    private func lastVillage(_ v: RecentVillages.Entry) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("LAST VILLAGE").font(SV.font(12, .heavy)).foregroundStyle(SV.inkSoft)
                Text(v.name).font(SV.font(17, .heavy)).foregroundStyle(SV.ink).lineLimit(1)
            }
            Spacer()
            Button { Task { await model.open(v.id) } } label: {
                Text("▶️ Play!").font(SV.font(18, .heavy)).padding(.horizontal, 22).padding(.vertical, 12)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 20))
            .accessibilityIdentifier("play-last")
        }
        .padding(14)
        .background(.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(SV.ink.opacity(0.1), lineWidth: 2))
    }

    private var createForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Village name").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            TextField("e.g. Maya’s Village", text: $name)
                .font(SV.font(17, .medium))
                .padding(12)
                .background(.white, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(SV.ink.opacity(0.12), lineWidth: 2))
            Text("Pick a world").font(SV.font(14)).foregroundStyle(SV.inkSoft)
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                ForEach(ThemeAsset.ids, id: \.self) { id in themeCard(id) }
            }
            DisclosureGroup(isExpanded: $showPassword) {
                SecureField("Password (optional)", text: $password)
                    .padding(12)
                    .background(.white, in: RoundedRectangle(cornerRadius: 14))
            } label: {
                Text("🔒 Grown-ups: Add a password (optional)").font(SV.font(14)).foregroundStyle(SV.ink)
            }
            .padding(12)
            .background(Color.white.opacity(0.7), in: RoundedRectangle(cornerRadius: 18))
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
            ForEach(recent.dropFirst()) { v in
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
