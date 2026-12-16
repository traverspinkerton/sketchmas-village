import SwiftUI

@main
struct SketchVillageApp: App {
    @StateObject private var model = AppModel()

    init() {
        // Earlier builds remembered an optional artist name across villages.
        UserDefaults.standard.removeObject(forKey: "artist")
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .statusBarHidden(true)
                .onOpenURL { url in
                    if let code = VillageCode.extract(url.absoluteString) { Task { await model.open(code) } }
                }
                .task {
                    // Automation: `simctl launch ... -village <code>` opens a village directly.
                    if let code = UserDefaults.standard.string(forKey: "village"), VillageCode.isValid(code) {
                        await model.open(code)
                    }
                }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.scenePhase) private var phase
    private var soundtrack: String? { phase == .active && model.screen == .village ? model.theme.music : nil }

    var body: some View {
        ZStack {
            Color(hex: model.theme.clearColor).ignoresSafeArea()
            GameViewRepresentable(model: model).ignoresSafeArea()
            switch model.screen {
            case .home:
                HomeView().transition(.opacity)
            case .loading(let code):
                LoadingView(code: code)
            case .village:
                VillageHUD().transition(.opacity)
            }
            if let err = model.engineError {
                Text(err).font(SV.font(15)).padding().frosted().padding()
            }
        }
        .onChange(of: soundtrack, initial: true) { _, tune in
            if let tune { VillageAudio.start(tune) } else { VillageAudio.stop() }
        }
        .animation(.easeInOut(duration: 0.25), value: model.screen)
    }
}

struct LoadingView: View {
    let code: String
    var body: some View {
        VStack(spacing: 12) {
            ProgressView().tint(SV.ink)
            Text("Visiting \(code)…").font(SV.font(17)).foregroundStyle(SV.ink)
        }
        .padding(24)
        .frosted()
    }
}
