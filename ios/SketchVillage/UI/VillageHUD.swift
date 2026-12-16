import CoreImage.CIFilterBuiltins
import SwiftUI

/// The in-village overlay (index.html HUD + kids.ts): village card, buttons,
/// name labels, joystick, Draw!/Wave!/Jump and the panels.
struct VillageHUD: View {
    @EnvironmentObject var model: AppModel
    enum Panel: String, Identifiable { case character, friends, invite, settings, debug, trail, sketch; var id: String { rawValue } }
    @State private var panel: Panel?
    @State private var hintGone = false
    @Environment(\.verticalSizeClass) private var verticalSize
    private var compact: Bool { verticalSize == .compact }

    var body: some View {
        ZStack {
            if !model.showWelcome && !model.needsUnlock && !model.sheetOpen && !model.drawSheetOpen,
               let engine = model.engine, let trail = engine.trail {
                TrailMarkers(engine: engine, trail: trail)
            }
            LabelsLayer(labels: model.labels).allowsHitTesting(false)
            JoystickLayer().allowsHitTesting(false)
            VStack(spacing: 10) {
                topBar
                HStack {
                    if !compact { findFriend }
                    Spacer()
                    if let engine = model.engine, let trail = engine.trail {
                        TrailTip(engine: engine, trail: trail)
                    }
                }
                Spacer()
                batchPill
                bottomBar
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 8)
            if let t = model.toast {
                Text(t).font(SV.font(16)).foregroundStyle(SV.ink).multilineTextAlignment(.center)
                    .padding(.horizontal, 18).padding(.vertical, 12).frosted()
                    .padding(.horizontal, 30)
                    .frame(maxHeight: .infinity, alignment: .top).padding(.top, 150)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
            }
            if let c = model.celebration {
                VStack(spacing: 4) {
                    Text("🎉 Yay! Meet").font(SV.font(18)).foregroundStyle(SV.ink)
                    Text(c.name).font(SV.font(30, .heavy)).foregroundStyle(SV.berry)
                    if let a = c.artist, !a.isEmpty { Text("drawn by \(a)").font(SV.font(15, .medium)).foregroundStyle(SV.inkSoft) }
                }
                .padding(.horizontal, 22).padding(.vertical, 12).frosted(28)
                .frame(maxHeight: .infinity, alignment: .bottom).padding(.bottom, 170) // below the newcomer, not over it
                .transition(.scale.combined(with: .opacity))
                .allowsHitTesting(false)
            }
            if model.showWelcome && !model.needsUnlock {
                Color.black.opacity(0.24).ignoresSafeArea().onTapGesture {}
                ViewThatFits(in: .vertical) {
                    WelcomeCard().fixedSize(horizontal: false, vertical: true)
                    ScrollView { WelcomeCard() }
                }
            }
        }
        .animation(.spring(response: 0.35, dampingFraction: 0.75), value: model.toast)
        .animation(.spring(response: 0.4, dampingFraction: 0.7), value: model.celebration?.id)
        .sheet(item: $panel, onDismiss: { model.sheetOpen = false }) { p in
            Group {
                switch p {
                case .character: CharacterSheet()
                case .friends: FriendsSheet(onVisit: { panel = nil })
                case .invite: GrownUpSheet(reason: "invite a friend") { InviteSheet() }
                case .settings: GrownUpSheet(reason: "open village settings") { SettingsSheet() }
                case .debug: DebugMenu()
                case .sketch: SketchPad(model: model)
                case .trail:
                    if let engine = model.engine, let trail = engine.trail {
                        TrailMap(engine: engine, trail: trail)
                    }
                }
            }
            .environmentObject(model)
        }
        .sheet(isPresented: $model.drawSheetOpen) {
            DrawSheet().environmentObject(model)
        }
        .sheet(isPresented: Binding(get: { model.needsUnlock }, set: { if !$0 && model.needsUnlock { model.goHome() } })) {
            UnlockSheet().environmentObject(model).interactiveDismissDisabled()
        }
    }

    private func open(_ p: Panel) {
        model.sheetOpen = true
        panel = p
    }

    private var topBar: some View {
        let layout = compact ? AnyLayout(HStackLayout(spacing: 8)) : AnyLayout(VStackLayout(spacing: 8))
        return layout {
            HStack(spacing: 5) {
                Button { model.goHome() } label: {
                    Image(systemName: "house.fill").font(.system(size: 20)).foregroundStyle(SV.pine)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Leave village")
                VStack(alignment: .leading, spacing: 1) {
                    Text(model.info?.name ?? "Village").font(SV.font(17, .heavy)).foregroundStyle(SV.ink).lineLimit(1)
                    Text(model.isVillageOwner ? "Village owner" : "Guest").foregroundStyle(SV.pine).font(SV.font(12)).lineLimit(1)
                }
                Spacer(minLength: 0)
                PostcardButton(model: model)
                roundButton("⚙️", "settings") { open(.settings) }
            }
            .padding(4)
            .frosted(26)
            HStack(spacing: 5) {
                if let engine = model.engine, let trail = engine.trail {
                    TrailButton(engine: engine, trail: trail) { open(.trail) }
                }
                if !compact { Spacer(minLength: 0) }
                roundButton(CharacterMeta.of(model.character).emoji, "character") { open(.character) }
                Button { open(.friends) } label: {
                    HStack(spacing: 2) { Text("❤️"); Text("\(model.creations.count)").font(SV.font(14, .heavy)) }
                        .padding(.horizontal, 6).frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(PillButtonStyle())
                .accessibilityLabel("Drawings")
                if model.isVillageOwner {
                    Button { open(.invite) } label: { Image(systemName: "qrcode").font(.system(size: 20, weight: .bold)).frame(width: 44, height: 44) }
                        .buttonStyle(PillButtonStyle())
                        .accessibilityLabel("Invite")
                }
                Button { model.openDraw() } label: { Image(systemName: "photo.on.rectangle.angled").font(.system(size: 19)).frame(width: 44, height: 44) }
                    .buttonStyle(PillButtonStyle())
                    .accessibilityLabel("Photograph or choose a drawing")
                    .accessibilityIdentifier("btn-camera")
            }
        }
    }

    private func roundButton(_ label: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(label).font(.system(size: 20)).frame(width: 44, height: 44) }
            .buttonStyle(PillButtonStyle())
            .accessibilityLabel(id.capitalized)
            .accessibilityIdentifier("btn-\(id)")
    }

    @ViewBuilder private var findFriend: some View {
        if let id = model.findFriendId, let c = model.creations.first(where: { $0.id == id }), let engine = model.engine {
            Button { model.visit(c) } label: {
                HStack(spacing: 8) {
                    AsyncImage(url: API.shared.imageURL(world: model.info?.id ?? "", id: c.id)) { img in
                        img.resizable().scaledToFit()
                    } placeholder: { Color.clear }
                    .frame(width: 34, height: 34)
                    .background(Color(hex: "#fff3d6"), in: Circle())
                    VStack(alignment: .leading, spacing: 0) {
                        Text("FIND FRIEND").font(SV.font(11, .heavy)).foregroundStyle(SV.pine)
                        Text(c.name).font(SV.font(15, .heavy)).foregroundStyle(SV.ink).lineLimit(1)
                    }
                    FriendArrow(engine: engine, target: c.id)
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(.white.opacity(0.92), in: Capsule())
                .overlay(Capsule().stroke(SV.pine, lineWidth: 2.5))
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder private var batchPill: some View {
        let jobs = model.magicQueue?.jobs ?? []
        let left = jobs.filter { $0.state == .waiting || $0.state == .looking || $0.state == .lifting }.count
        let stuck = jobs.filter { $0.state == .failed || $0.state == .nothing }.count
        if !model.drawSheetOpen && (left > 0 || stuck > 0) {
            let hasError = left == 0 && stuck > 0
            let text = left > 0
                ? (left == 1 ? "Waking up your drawing…" : "Waking up \(left) drawings…")
                : (stuck == 1 ? "One photo needs another look" : "\(stuck) photos need another look")
            let frac = model.magicAdded > 0 ? CGFloat(max(0, model.magicAdded - left)) / CGFloat(model.magicAdded) : 0
            Button { model.openMagic() } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(hasError ? SV.berry : SV.pine)
                        .frame(width: 9, height: 9)
                    Text(text)
                        .font(SV.font(14, .bold))
                        .foregroundStyle(SV.ink)
                    if left > 0 {
                        ZStack(alignment: .leading) {
                            Capsule().fill(SV.ink.opacity(0.12)).frame(width: 48, height: 6)
                            Capsule().fill(SV.pine).frame(width: max(6, 48 * frac), height: 6)
                        }
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(.white.opacity(0.95), in: Capsule())
                .overlay(Capsule().stroke(hasError ? SV.berry : SV.pine, lineWidth: 2))
                .shadow(color: SV.ink.opacity(0.18), radius: 6, y: 2)
            }
            .buttonStyle(.plain)
        }
    }

    private var bottomBar: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 10) {
                if !hintGone && !compact {
                    Text("👈 Drag left to walk • 👆 Tap a friend!")
                        .font(SV.font(13)).foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 8)
                        .background(SV.ink.opacity(0.7), in: Capsule())
                        .task { try? await Task.sleep(nanoseconds: 9_000_000_000); withAnimation { hintGone = true } }
                }
                Button { open(.sketch) } label: {
                    Label("Draw!", systemImage: "pencil.tip").font(SV.font(24, .heavy))
                        .padding(.horizontal, 20).padding(.vertical, 16)
                }
                .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 32))
                .accessibilityIdentifier("btn-draw")
            }
            HStack(alignment: .bottom) {
                Spacer()
                VStack(spacing: 14) {
                    Button { model.wave() } label: {
                        VStack(spacing: 0) { Text("👋").font(.system(size: 28)); Text("Wave!").font(SV.font(13, .heavy)) }
                            .frame(width: 68, height: 68)
                    }
                    .buttonStyle(ChunkyButtonStyle(color: SV.gold, base: Color(hex: "#d9a400"), foreground: SV.ink, radius: 34))
                    Button { model.jump() } label: {
                        VStack(spacing: 0) { Image(systemName: "arrow.up").font(.system(size: 24, weight: .heavy)); Text("Jump").font(SV.font(13, .heavy)) }
                            .frame(width: 68, height: 68)
                    }
                    .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 34))
                    .accessibilityIdentifier("btn-jump")
                }
            }
        }
    }
}

/// Arrow in the Find Friend pill pointing at the friend relative to the camera.
struct FriendArrow: View {
    let engine: GameEngine
    let target: String
    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.1)) { _ in
            let angle: Double = {
                guard let c = engine.creatures?.list[target] else { return 0 }
                let p = engine.player.pos
                let a = atan2(c.pos.x - p.x, c.pos.z - p.z)
                let fwd = engine.controls.yaw + .pi
                return Double(fwd - a)
            }()
            Image(systemName: "arrow.up").font(.system(size: 15, weight: .heavy)).foregroundStyle(.white)
                .frame(width: 30, height: 30).background(SV.pine, in: Circle())
                .rotationEffect(.radians(angle))
        }
    }
}

struct LabelsLayer: View {
    let labels: [ScreenLabel]
    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(labels) { l in
                Text(l.greeting)
                    .font(SV.font(13, .semibold))
                    .foregroundStyle(SV.ink)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .background(.white.opacity(0.96), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .shadow(color: SV.ink.opacity(0.18), radius: 5, y: 2)
                    .frame(maxWidth: 220)
                    .fixedSize(horizontal: false, vertical: true)
                    .opacity(l.talking ? 1 : 0)
                    .scaleEffect(l.near ? 1 : 0.88)
                    .animation(.easeOut(duration: 0.3), value: l.talking)
                    .position(x: l.point.x, y: l.point.y - 22)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct JoystickLayer: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack(alignment: .topLeading) {
            if let j = model.joystick {
                ZStack {
                    Circle().fill(.white.opacity(0.28)).frame(width: 120, height: 120)
                        .overlay(Circle().stroke(.white.opacity(0.8), lineWidth: 3))
                    Circle().fill(.white.opacity(0.92)).frame(width: 52, height: 52)
                        .shadow(color: SV.ink.opacity(0.25), radius: 4, y: 2)
                        .offset(j.knob)
                }
                .position(j.origin)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct WelcomeCard: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        VStack(spacing: 12) {
            Text(model.info?.name ?? "Sketch Village").font(SV.font(26, .heavy)).foregroundStyle(SV.berry).multilineTextAlignment(.center)
            Text(model.theme.tagline).font(SV.font(15, .medium)).foregroundStyle(SV.ink).multilineTextAlignment(.center)
            Text("Pick your buddy").font(SV.font(13)).foregroundStyle(SV.inkSoft)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 6), spacing: 2) {
                ForEach(CharacterMeta.all) { c in
                    Button { model.setCharacter(c.id) } label: {
                        Text(c.emoji).font(.system(size: 26)).frame(width: 44, height: 44)
                            .background(Color(hex: c.swatch), in: Circle())
                            .overlay(Circle().stroke(model.character == c.id ? SV.pine : .clear, lineWidth: 3))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(c.label)
                    .accessibilityAddTraits(model.character == c.id ? .isSelected : [])
                }
            }
            Button { model.startPlaying() } label: {
                Text("▶️ Let’s play!").font(SV.font(20, .heavy)).frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 22))
            .accessibilityIdentifier("btn-start")
        }
        .padding(14)
        .background(SV.cream.opacity(0.97), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .shadow(color: SV.ink.opacity(0.25), radius: 20, y: 8)
        .padding(.horizontal, 8)
        .frame(maxWidth: 460)
    }
}

// MARK: Panels

struct CharacterSheet: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), spacing: 12) {
                        ForEach(CharacterMeta.all) { c in
                            Button { model.setCharacter(c.id) } label: {
                                VStack(spacing: 6) {
                                    Text(c.emoji).font(.system(size: 36)).frame(width: 64, height: 64).background(Color(hex: c.swatch), in: Circle())
                                    Text(c.label).font(SV.font(15)).foregroundStyle(SV.ink)
                                }
                                .frame(maxWidth: .infinity).padding(.vertical, 10)
                                .background(.white, in: RoundedRectangle(cornerRadius: 18))
                                .overlay(RoundedRectangle(cornerRadius: 18).stroke(model.character == c.id ? SV.pine : SV.ink.opacity(0.1), lineWidth: model.character == c.id ? 3 : 2))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    Text("Scarf colour").font(SV.font(15)).foregroundStyle(SV.inkSoft)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 10) {
                        ForEach(Manifest.shared.scarfSwatches) { s in
                            Button { model.setScarf(s.hex) } label: {
                                Circle().fill(Color(hex: s.hex)).frame(width: 40, height: 40)
                                    .overlay(Circle().stroke(model.scarf == s.hex.lowercased() ? SV.ink : .white, lineWidth: 3))
                                    .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                            }
                            .accessibilityLabel("\(s.label) scarf")
                        }
                    }
                }
                .padding(18)
            }
            .background(SV.cream)
            .navigationTitle("Choose your buddy")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}

struct FriendsSheet: View {
    @EnvironmentObject var model: AppModel
    var onVisit: () -> Void
    @State private var confirm: Creation?
    @State private var showSaved = false
    var body: some View {
        NavigationStack {
            List {
                if model.isVillageOwner {
                    Button { showSaved = true } label: {
                        Label("Saved drawings", systemImage: "archivebox")
                    }
                }
                if model.creations.isEmpty {
                    Text("No drawings yet. Tap Draw! to add the first friend.").font(SV.font(15, .medium)).foregroundStyle(SV.inkSoft)
                }
                ForEach(model.creations) { c in
                    Button { model.visit(c); onVisit() } label: {
                        HStack(spacing: 12) {
                            AsyncImage(url: API.shared.imageURL(world: model.info?.id ?? "", id: c.id)) { $0.resizable().scaledToFit() } placeholder: { Color.clear }
                                .frame(width: 52, height: 52).background(Color(hex: "#fff3d6"), in: RoundedRectangle(cornerRadius: 12))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.name).font(SV.font(17, .heavy)).foregroundStyle(SV.ink)
                                Text(c.kind + (c.artist.map { " · by \($0)" } ?? "")).font(SV.font(13, .medium)).foregroundStyle(SV.inkSoft)
                            }
                            Spacer()
                            Text("🧭 Go see!").font(SV.font(13, .heavy)).foregroundStyle(.white)
                                .padding(.horizontal, 10).padding(.vertical, 6).background(SV.pine, in: Capsule())
                        }
                    }
                    .swipeActions {
                        if model.isVillageOwner { Button("Remove", role: .destructive) { confirm = c } }
                    }
                }
            }
            .navigationTitle("Friends (\(model.creations.count))")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $showSaved) {
                if model.isVillageOwner, let world = model.info?.id {
                    GrownUpSheet(reason: "manage saved drawings") {
                        SavedDrawings(world: world)
                    }
                }
            }
            .sheet(item: $confirm) { drawing in
                ScrollView {
                    GrownUpCheck(reason: "remove \(drawing.name) from the village", cancel: { confirm = nil }) {
                        confirm = nil
                        Task { await model.delete(drawing) }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct SavedDrawings: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let world: String
    @State private var items: [Creation] = []
    @State private var next: String?
    @State private var pending: Creation?
    @State private var busy = false
    @State private var loaded = false
    @State private var message: String?
    @State private var issue: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Up to 150 friends can play at once. When the village is full, adding or restoring a friend saves the one who has been playing longest here.")
                    if let message { Text(message).foregroundStyle(SV.pine) }
                    if let issue {
                        Text(issue).foregroundStyle(SV.berry)
                        Button("Refresh") { Task { await refresh() } }
                    }
                    if busy { ProgressView("Updating…") }
                    if loaded && items.isEmpty && !busy && issue == nil {
                        Text("No saved drawings yet.").foregroundStyle(.secondary)
                    }
                }
                ForEach(items) { c in
                    HStack {
                        AsyncImage(url: API.shared.imageURL(world: world, id: c.id)) {
                            $0.resizable().scaledToFit()
                        } placeholder: { Image(systemName: "photo") }
                        .frame(width: 52, height: 52)
                        Text(c.name).font(SV.font(17, .heavy))
                        Spacer()
                        Button("Restore") { Task { await change(c, deleting: false) } }
                            .buttonStyle(.bordered).tint(SV.pine)
                        Button(role: .destructive) { pending = c } label: {
                            Image(systemName: "trash").frame(width: 44, height: 44)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Delete \(c.name)")
                    }
                }
                if let next {
                    Button("Load more") { Task { await refresh(before: next) } }
                }
            }
            .disabled(busy)
            .refreshable { await refresh() }
            .navigationTitle("Saved drawings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .alert("Delete this drawing?", isPresented: Binding(
                get: { pending != nil }, set: { if !$0 { pending = nil } }
            ), presenting: pending) { drawing in
                Button("Delete", role: .destructive) { Task { await change(drawing, deleting: true) } }
                Button("Cancel", role: .cancel) {}
            } message: { drawing in
                Text("This permanently deletes \(drawing.name). You can’t undo it.")
            }
            .task { await refresh() }
            .onChange(of: model.creations.map(\.id)) { _, ids in
                guard !busy else { return }
                let active = Set(ids)
                items.removeAll { active.contains($0.id) }
                message = "The village changed. Pull down to refresh saved drawings."
            }
        }
    }

    private func refresh(before: String? = nil) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        message = nil
        await load(before: before)
        if before == nil { await model.refreshActiveDrawings(world: world) }
    }

    private func load(before: String? = nil) async {
        issue = nil
        do {
            let page = try await API.shared.listArchive(world, before: before)
            if before == nil { items = [] }
            var seen = Set(items.map(\.id))
            items.append(contentsOf: page.creations.filter { seen.insert($0.id).inserted })
            next = page.next
            loaded = true
        } catch {
            issue = "Couldn’t load saved drawings. Check your connection and refresh."
        }
    }

    private func change(_ c: Creation, deleting: Bool) async {
        guard !busy, model.isVillageOwner, model.info?.id == world else { return }
        busy = true
        defer { busy = false }
        do {
            if deleting {
                try await API.shared.deleteCreation(world, id: c.id, archived: true)
                message = "Deleted \(c.name)."
            } else {
                let swapped = try await model.restoreSaved(c, world: world)
                message = swapped ? "\(c.name) is back! Another friend moved here." : "\(c.name) is back in the village!"
            }
            items.removeAll { $0.id == c.id }
        } catch {
            message = "Couldn’t complete that change. Check the latest drawings before trying again."
            await model.refreshActiveDrawings(world: world)
        }
        // A restore can put a different drawing at the front of the archive.
        // Always refresh, including when server state changed under us.
        await load()
    }
}

struct InviteSheet: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        let link = API.shared.villageLink(model.info?.id ?? "")
        VStack(spacing: 16) {
            Text("Invite a friend").font(SV.font(22, .heavy)).foregroundStyle(SV.ink)
            if let img = qr(link.absoluteString) {
                Image(uiImage: img).interpolation(.none).resizable().scaledToFit().frame(width: 220, height: 220)
                    .padding(10).background(.white, in: RoundedRectangle(cornerRadius: 18))
            }
            Text(model.info?.id ?? "").font(SV.font(18, .heavy)).foregroundStyle(SV.pine)
            if model.info?.locked == true { Text("🔒 Visitors will need the password.").font(SV.font(14, .medium)).foregroundStyle(SV.inkSoft) }
            ShareLink(item: link) { Label("Share link", systemImage: "square.and.arrow.up").font(SV.font(17)) }
                .buttonStyle(.borderedProminent).tint(SV.pine)
        }
        .padding(24)
        .presentationDetents([.large])
    }

    private func qr(_ s: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(s.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var password = ""
    @State private var error: String?
    @State private var showDebug = false
    var body: some View {
        NavigationStack {
            Form {
                Section("Sound") { AudioControls() }
                if model.isVillageOwner {
                    Section("Village name") { TextField("Name", text: $name) }
                    Section("Guest password") {
                        SecureField("New password (8–128 characters)", text: $password)
                        Text("Changing the password signs out all guests.").font(.footnote)
                    }
                } else {
                    Section("Guest access") { Text("You can visit and draw. Use the device that created this village to invite guests, change settings or remove drawings.") }
                }
                if let error { Text(error).foregroundStyle(SV.berry) }
                Section("Graphics") {
                    Picker("Style", selection: Binding(get: { model.engine?.graphics.style ?? .storybook }, set: { model.setStyle($0) })) {
                        ForEach(GraphicsStyle.allCases) { Text($0.label).tag($0) }
                    }
                    Button("Debug menu…") { showDebug = true }
                }
                Section { Button("Leave village", role: .destructive) { dismiss(); model.goHome() } }
            }
            .navigationTitle("Grown-ups: Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.isVillageOwner ? "Save" : "Done") {
                        guard model.isVillageOwner else { dismiss(); return }
                        Task {
                            let pw = password.isEmpty ? nil : password
                            let n = VillageCode.cleanName(name, max: 40)
                            error = await model.saveSettings(name: n.isEmpty || n == model.info?.name ? nil : n, password: pw)
                            if error == nil { dismiss() }
                        }
                    }
                }
            }
            .onAppear { name = model.info?.name ?? "" }
            .sheet(isPresented: $showDebug) { DebugMenu().environmentObject(model) }
        }
    }
}

struct UnlockSheet: View {
    @EnvironmentObject var model: AppModel
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        VStack(spacing: 14) {
            Text("🔒").font(.system(size: 44))
            Text(model.info?.name ?? "Locked village").font(SV.font(22, .heavy)).foregroundStyle(SV.ink)
            Text(model.unlockMessage ?? "This village is password-protected. Ask a grown-up for the password.")
                .font(SV.font(15, .medium)).foregroundStyle(SV.inkSoft).multilineTextAlignment(.center)
            SecureField("Password", text: $password)
                .padding(12).background(.white, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(SV.ink.opacity(0.15), lineWidth: 2))
                .onSubmit { go() }
            if let error { Text(error).font(SV.font(14)).foregroundStyle(SV.berry) }
            Button { go() } label: {
                HStack { if busy { ProgressView().tint(.white) }; Text("Unlock").font(SV.font(19, .heavy)) }
                    .frame(maxWidth: .infinity).padding(.vertical, 12)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 20))
            Button("Back home") { model.goHome() }.font(SV.font(15)).foregroundStyle(SV.inkSoft)
        }
        .padding(24)
        .background(SV.cream)
        .presentationDetents([.medium])
    }

    private func go() {
        guard !password.isEmpty, !busy else { return }
        busy = true
        Task {
            error = await model.unlock(password: password)
            busy = false
        }
    }
}

struct DebugMenu: View {
    @EnvironmentObject var model: AppModel
    @State private var apiURL = API.shared.baseOverride ?? ""
    var body: some View {
        NavigationStack {
            Form {
                Section("Graphics style") {
                    Picker("Style", selection: Binding(get: { model.engine?.graphics.style ?? .storybook }, set: { model.setStyle($0) })) {
                        ForEach(GraphicsStyle.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.inline)
                }
                Section("Quality") {
                    Picker("Tier", selection: Binding<String>(get: { model.engine?.tierLocked == true ? (model.engine?.graphics.tier.rawValue ?? "auto") : "auto" },
                                                            set: { model.lockTier($0 == "auto" ? nil : QualityTier(rawValue: $0)) })) {
                        Text("Adaptive").tag("auto")
                        ForEach(QualityTier.allCases) { Text($0.rawValue.capitalized).tag($0.rawValue) }
                    }
                    LabeledContent("FPS", value: String(format: "%.0f", model.stats.fps))
                    LabeledContent("Avg frame", value: String(format: "%.1f ms", model.stats.frameMs))
                    LabeledContent("Tier", value: model.stats.tier.rawValue)
                    LabeledContent("Drawable", value: "\(Int(model.stats.drawableSize.width))×\(Int(model.stats.drawableSize.height))")
                    LabeledContent("Renderables", value: "\(model.stats.renderables)")
                }
                Section("API server") {
                    TextField(API.defaultBaseURL, text: $apiURL).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    Button("Use this server") { API.shared.setBaseOverride(apiURL.isEmpty ? nil : apiURL) }
                    LabeledContent("Current", value: API.shared.baseURL.absoluteString)
                }
            }
            .navigationTitle("Debug")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
