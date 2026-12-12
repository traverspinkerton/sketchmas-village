import QuartzCore
import SwiftUI

/// Use the engine's current projection so the markers stay over their ground
/// locations while looking around, jumping and zooming.
struct TrailMarkers: View {
    let engine: GameEngine
    let trail: StarTrail
    @EnvironmentObject var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30)) { _ in
            let time = Float(CACurrentMediaTime().truncatingRemainder(dividingBy: 100))
            ZStack(alignment: .topLeading) {
                Color.clear.allowsHitTesting(false)
                ForEach(trail.stops.indices, id: \.self) { index in
                    if !trail.found(index) {
                        let stop = trail.stops[index]
                        let p = stop.point
                        let bob: Float = reduceMotion ? 0 : sin(time * 2 + Float(index)) * 0.16
                        let height = WorldLayout.groundHeight(p.x, p.y) + 1.5 + bob
                        if let (point, depth) = engine.trailPoint(SIMD3(p.x, height, p.y)), depth < 26 {
                            Button { model.guide(to: p) } label: {
                                Text("⭐").font(.system(size: CGFloat(min(42, 290 / depth))))
                                    .shadow(color: .orange, radius: 4)
                                    .frame(width: 44, height: 44)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Walk to \(stop.name)")
                            .position(point)
                        }
                    }
                }
                if trail.buddy, let point = buddyPoint(time) {
                    Text("🌟").font(.system(size: 29)).shadow(color: .orange, radius: 6)
                        .position(point).allowsHitTesting(false).accessibilityHidden(true)
                }
            }
        }
        .ignoresSafeArea()
    }

    private func buddyPoint(_ time: Float) -> CGPoint? {
        let yaw = engine.controls.yaw
        let bob: Float = reduceMotion ? 0 : sin(time * 3) * 0.15
        let p = engine.player.pos + SIMD3(cos(yaw) * 1.1, 1.8 + bob, -sin(yaw) * 1.1)
        return engine.trailPoint(p)?.0
    }
}

struct TrailButton: View {
    let engine: GameEngine
    let trail: StarTrail
    let open: () -> Void
    @EnvironmentObject var model: AppModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.15)) { _ in
            Button(action: open) {
                VStack(spacing: 0) {
                    if let start = trail.started {
                        Text(String(format: "%.1fs", max(0, CACurrentMediaTime() - start)))
                            .monospacedDigit()
                    } else {
                        Text("Star Trail")
                    }
                    Text("⭐ \(trail.mask.nonzeroBitCount)/5").font(SV.font(16, .heavy))
                }
                .font(SV.font(12)).frame(minWidth: 72, minHeight: 44).padding(.horizontal, 4)
            }
            .buttonStyle(PillButtonStyle())
            .accessibilityIdentifier("btn-trail")
        }
    }
}

struct TrailTip: View {
    let engine: GameEngine
    let trail: StarTrail
    @EnvironmentObject var model: AppModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.2)) { _ in
            if let index = trail.nearby(engine.player.pos), trail.stops[index].action != .visit {
                let task = trail.stops[index].action
                Button { task == .jump ? model.jump() : model.wave() } label: {
                    Text("⭐ \(task.rawValue) here!").font(SV.font(16)).padding(.horizontal, 16).frame(height: 44)
                }
                .buttonStyle(ChunkyButtonStyle(color: SV.gold, base: .orange, foreground: SV.ink))
            } else if let id = model.meetInvitation, let v = engine.visitors[id] {
                Button { model.guide(to: SIMD2(v.pos.x, v.pos.z)) } label: {
                    Text("Meet \(CharacterMeta.of(v.character).emoji) →").font(SV.font(16))
                        .padding(.horizontal, 14).frame(height: 44)
                }
                .buttonStyle(PillButtonStyle())
            }
        }
    }
}

struct TrailMap: View {
    let engine: GameEngine
    let trail: StarTrail
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var choice: Int?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    Text("⭐ \(trail.mask.nonzeroBitCount) of 5  ·  " + (trail.complete ? "Star buddy unlocked!" : "Find a star buddy"))
                        .font(SV.font(17, .heavy))
                    TimelineView(.periodic(from: .now, by: 0.4)) { _ in
                        map
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .frame(maxWidth: 390)
                    if let index = choice ?? trail.stops.indices.first(where: { !trail.found($0) }) {
                        let stop = trail.stops[index]
                        Button {
                            model.guide(to: stop.point)
                            dismiss()
                        } label: {
                            VStack(spacing: 3) {
                                Text("Walk to \(stop.name) →").font(SV.font(18, .heavy))
                                if !trail.found(index), stop.action != .visit {
                                    Text("\(stop.action.rawValue) when you get there").font(SV.font(14))
                                }
                            }
                            .frame(maxWidth: .infinity, minHeight: 56)
                        }
                        .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44")))
                    }
                    if trail.complete || trail.started != nil {
                        if trail.best > 0 { Text(String(format: "🏆 Best time · %.1fs", trail.best)).font(SV.font(17)) }
                        Button(trail.started == nil ? "Start timed run" : "End timed run") {
                            trail.toggleTrial(now: CACurrentMediaTime())
                            if trail.started != nil { engine.resetPlayer() }
                            dismiss()
                        }
                        .buttonStyle(.borderedProminent).tint(SV.berry).controlSize(.large)
                        Button(trail.resting ? "Bring star back" : "Let star rest") {
                            trail.resting.toggle()
                            dismiss()
                        }.frame(minHeight: 44)
                    }
                    if model.visitors > 0 {
                        Button { model.rally(); dismiss() } label: {
                            Label("Meet here", systemImage: "mappin.and.ellipse").frame(minHeight: 44)
                        }
                        .buttonStyle(PillButtonStyle())
                        Text("Tap a visitor on the map to walk over.").font(SV.font(14))
                    }
                }
                .padding(20).frame(maxWidth: 480)
                .foregroundStyle(SV.ink)
                .frame(maxWidth: .infinity)
            }
            .background(SV.cream)
            .navigationTitle("Star Trail")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private var map: some View {
        GeometryReader { bounds in
            let side = min(bounds.size.width, bounds.size.height)
            ZStack {
                Circle().fill(Color(hex: "#d9efad")).overlay(Circle().stroke(.white, lineWidth: 6))
                Circle().stroke(Color(hex: "#eaba80"), lineWidth: 12).padding(side * 0.33)
                Ellipse().fill(Color(hex: "#70d5f2")).frame(width: side * 0.15, height: side * 0.13)
                    .position(location(-26, 9, side))
                ForEach(0..<18, id: \.self) { i in
                    let angle = Float(i) * .pi / 9
                    Text("🌲").font(.system(size: 16)).position(location(cos(angle) * 43, sin(angle) * 43, side))
                }
                ForEach(trail.stops.indices, id: \.self) { i in
                    pin(i, side: side)
                }
                Text(CharacterMeta.of(model.character).emoji).font(.system(size: 22))
                    .background(.white, in: Circle()).position(location(engine.player.pos.x, engine.player.pos.z, side))
                    .allowsHitTesting(false).accessibilityLabel("You")
                ForEach(engine.visitors.keys.sorted(), id: \.self) { id in
                    if let v = engine.visitors[id] {
                        Button {
                            model.guide(to: SIMD2(v.pos.x, v.pos.z))
                            dismiss()
                        } label: {
                            Text(CharacterMeta.of(v.character).emoji).font(.system(size: 23))
                                .padding(3).background(Color(hex: v.color), in: Circle()).frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Meet \(CharacterMeta.of(v.character).label)")
                        .position(location(v.pos.x, v.pos.z, side))
                    }
                }
            }
            .frame(width: side, height: side)
        }
    }

    private func location(_ x: Float, _ z: Float, _ side: CGFloat) -> CGPoint {
        CGPoint(x: side * (0.5 + CGFloat(x) / 100), y: side * (0.5 + CGFloat(z) / 100))
    }

    private func pin(_ index: Int, side: CGFloat) -> some View {
        let stop = trail.stops[index]
        let selected = choice ?? trail.stops.indices.first(where: { !trail.found($0) })
        return Button { choice = index } label: {
            Text(trail.found(index) ? "✅" : "⭐").font(.system(size: 24))
                .frame(width: 44, height: 44)
                .background(selected == index ? SV.berry : Color.white.opacity(0.8), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(stop.name + (trail.found(index) ? ", collected" : ", " + stop.action.rawValue))
        .position(location(stop.point.x, stop.point.y, side))
    }
}
