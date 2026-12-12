import SwiftUI
import AVFoundation

@MainActor
enum VillageAudio {
    private static var track: AVAudioPlayer?
    private static var effects: [String: AVAudioPlayer] = [:]
    private static func player(_ file: String) -> AVAudioPlayer? {
        try? AVAudioPlayer(contentsOf: AssetPaths.assets.appendingPathComponent("audio/" + file))
    }
    static func start(_ tune: String) {
        stop()
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        for name in ["jump", "wave", "star"] {
            effects[name] = player(name + ".wav")
            effects[name]?.volume = 0.65
            effects[name]?.prepareToPlay()
        }
        track = player(tune + ".m4a")
        track?.numberOfLoops = -1
        track?.volume = 0.32
        if !UserDefaults.standard.bool(forKey: "musicMuted") { track?.play() }
    }
    static func mute(_ muted: Bool) {
        if muted { track?.pause() } else { track?.play() }
    }
    static func stop() {
        track?.stop()
        track = nil
        effects.removeAll()
    }
    static func cue(_ name: String) {
        guard !UserDefaults.standard.bool(forKey: "effectsMuted"), let effect = effects[name] else { return }
        effect.currentTime = 0
        effect.play()
    }
}

struct AudioControls: View {
    @AppStorage("musicMuted") private var musicMuted = false
    @AppStorage("effectsMuted") private var effectsMuted = false
    var body: some View {
        Toggle("Music", isOn: Binding(get: { !musicMuted }, set: { musicMuted = !$0; VillageAudio.mute(!$0) }))
        Toggle("Sound effects", isOn: Binding(get: { !effectsMuted }, set: { effectsMuted = !$0 }))
    }
}
