import simd
import XCTest
@testable import SketchVillage

final class GroundTests: XCTestCase {
    func testGroundMatchesWebReference() {
        // Values computed with groundHeight() from src/world.ts.
        let ref: [(Float, Float, Float)] = [(0, 11, 0), (25, 10, 0.157167), (-30, -20, -0.302847), (10, 40, 0.099186), (-26, 9, 0), (50, 5, 0.618186)]
        for (x, z, h) in ref { XCTAssertEqual(WorldLayout.groundHeight(x, z), h, accuracy: 1e-4, "(\(x), \(z))") }
    }

    func testGroundIsFinite() {
        for x in stride(from: Float(-50), through: 50, by: 5) {
            for z in stride(from: Float(-50), through: 50, by: 5) {
                XCTAssertTrue(WorldLayout.groundHeight(x, z).isFinite)
            }
        }
    }

    func testRaycastGroundHitsBelowCamera() {
        let o = SIMD3<Float>(0, 10, 10)
        let d = simd_normalize(SIMD3<Float>(0, -1, -1))
        let hit = raycastGround(origin: o, direction: d)
        XCTAssertNotNil(hit)
        if let h = hit {
            XCTAssertEqual(h.x, 0, accuracy: 0.2)
            XCTAssertEqual(h.y, 0, accuracy: 1.0)
        }
        XCTAssertNil(raycastGround(origin: o, direction: SIMD3(0, 1, 0)))
    }
}

final class InstanceTests: XCTestCase {
    func testExpandInstancesFollowsSpecRecipe() {
        // One triangle, two instances: translate (5,0,2) and rotate 90° about Y with scale 2.
        let base = GeoData(positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2])
        let a = M.translation(SIMD3(5, 0, 2))
        let b = M.compose(position: SIMD3(-3, 0, 4), rotation: SIMD3(0, .pi / 2, 0), scale: SIMD3(repeating: 2))
        func arr(_ m: float4x4) -> [Float] { [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] } }
        let world = M.translation(SIMD3(10, 0, 20))
        let g = GeoData.expandInstances(base: base, matrices: arr(a) + arr(b), colors: [1, 0.5, 0.25, 1, 1, 1], world: world)
        XCTAssertEqual(g.vertexCount, 6)
        XCTAssertEqual(g.indices, [0, 1, 2, 3, 4, 5])
        // pos = M·p
        XCTAssertEqual(g.positions[3], 6, accuracy: 1e-5)
        XCTAssertEqual(g.positions[5], 2, accuracy: 1e-5)
        // c0 = base position
        XCTAssertEqual(Array(g.c0[4..<8]), [1, 0, 0, 1])
        // c1 = (M[12]+W[12], M[14]+W[14], atan2(M[8], M[0]), |M col0|)
        XCTAssertEqual(g.c1[0], 15, accuracy: 1e-5)
        XCTAssertEqual(g.c1[1], 22, accuracy: 1e-5)
        XCTAssertEqual(g.c1[12], 7, accuracy: 1e-5)
        XCTAssertEqual(g.c1[13], 24, accuracy: 1e-5)
        XCTAssertEqual(g.c1[14], atan2(b.columns.2.x, b.columns.0.x), accuracy: 1e-5)
        XCTAssertEqual(g.c1[15], 2, accuracy: 1e-5)
        // colour × instance colour
        XCTAssertEqual(g.colors[1], 0.5, accuracy: 1e-6)
        XCTAssertEqual(g.colors[2], 0.25, accuracy: 1e-6)
        // normals are transformed and normalized: +Z rotated 90° about Y → +X
        XCTAssertEqual(g.normals![9], 1, accuracy: 1e-5)
    }
}

final class InflateTests: XCTestCase {
    private func disc(size: Int = 96, radius: Float = 36) -> RGBAImage {
        var img = RGBAImage(width: size, height: size)
        let c = Float(size) / 2
        for y in 0..<size {
            for x in 0..<size where hypotf(Float(x) + 0.5 - c, Float(y) + 0.5 - c) < radius {
                let o = (y * size + x) * 4
                img.pixels[o] = 230; img.pixels[o + 1] = 80; img.pixels[o + 2] = 70; img.pixels[o + 3] = 255
            }
        }
        return img
    }

    func testDistanceTransform() {
        // 5x5 with a single outside pixel in the corner.
        var inside = [UInt8](repeating: 1, count: 25)
        inside[0] = 0
        let d = Inflate.distanceTransform(inside, 5, 5)
        XCTAssertEqual(d.count, 25)
        XCTAssertLessThan(d[1], d[24])
    }

    func testInflateMakesClosedPuffyMesh() {
        let r = Inflate.inflate(disc(), resolution: 40)
        let g = r.geometry
        XCTAssertGreaterThan(g.positions.count, 300)
        XCTAssertEqual(r.aspect, 1, accuracy: 0.1)
        var minY = Float.infinity, maxZ: Float = 0, minZ: Float = 0
        var i = 0
        while i < g.positions.count {
            minY = min(minY, g.positions[i + 1])
            maxZ = max(maxZ, g.positions[i + 2])
            minZ = min(minZ, g.positions[i + 2])
            i += 3
        }
        XCTAssertEqual(minY, 0, accuracy: 0.05, "the body sits on y = 0")
        XCTAssertGreaterThan(maxZ, 0.05, "front is puffed")
        XCTAssertEqual(maxZ, -minZ, accuracy: 0.02, "back mirrors the front")
        XCTAssertGreaterThan(r.anatomy.width, 0.5)
        XCTAssertGreaterThan(r.anatomy.frontEyes.radius, 0)
    }

    func testCutoutTextureKeepsAlpha() {
        let tex = Inflate.cutoutTexture(disc(), maxSize: 64)
        XCTAssertLessThanOrEqual(max(tex.width, tex.height), 64)
        let mid = ((tex.height / 2) * tex.width + tex.width / 2) * 4
        XCTAssertGreaterThan(tex.pixels[mid + 3], 200)
    }
}

final class CutoutTests: XCTestCase {
    /// A dark-outlined, coloured circle drawn on off-white paper.
    private func photo() -> RGBAImage {
        let W = 300, H = 240
        var img = RGBAImage(width: W, height: H)
        for y in 0..<H {
            for x in 0..<W {
                let o = (y * W + x) * 4
                let d = hypotf(Float(x) - 150, Float(y) - 120)
                var c: (UInt8, UInt8, UInt8) = (236, 232, 222) // paper
                if d < 70 { c = (90, 160, 230) }                 // crayon fill
                if abs(d - 70) < 2.5 { c = (25, 25, 30) }        // pen outline
                img.pixels[o] = c.0; img.pixels[o + 1] = c.1; img.pixels[o + 2] = c.2; img.pixels[o + 3] = 255
            }
        }
        return img
    }

    func testOtsuSplitsBimodal() {
        // Returns the centre of the last background bin, like otsu() in cutout.ts.
        let v = [Float](repeating: 0.1, count: 500) + [Float](repeating: 0.8, count: 500)
        let t = Cutout.otsu(v)
        XCTAssertEqual(t, 12.5 / 128, accuracy: 1e-6)
    }

    func testAutoThresholdIsClamped() {
        let a = Cutout.analyze(photo())
        XCTAssertGreaterThanOrEqual(a.autoThreshold, 0.14)
        XCTAssertLessThanOrEqual(a.autoThreshold, 0.32)
    }

    func testCutoutFindsTheCircle() throws {
        let a = Cutout.analyze(photo())
        let cut = try XCTUnwrap(Cutout.makeCutout(a, threshold: a.autoThreshold))
        XCTAssertEqual(cut.aspect, 1, accuracy: 0.1)
        XCTAssertGreaterThan(cut.coverage, 0.15)
        XCTAssertLessThan(cut.coverage, 0.4)
        // Centre is opaque, corner transparent.
        let img = cut.image
        XCTAssertGreaterThan(img.pixels[((img.height / 2) * img.width + img.width / 2) * 4 + 3], 250)
        XCTAssertEqual(img.pixels[3], 0)
    }

    func testBlankPaperHasNoDrawing() {
        var img = RGBAImage(width: 200, height: 160, fill: 235)
        for i in stride(from: 3, to: img.pixels.count, by: 4) { img.pixels[i] = 255 }
        let a = Cutout.analyze(img)
        XCTAssertNil(Cutout.makeCutout(a, threshold: a.autoThreshold))
    }
}

final class VillageCodeTests: XCTestCase {
    func testExtract() {
        XCTAssertEqual(VillageCode.extract("  Maya-Village-k3x9 "), "maya-village-k3x9")
        XCTAssertEqual(VillageCode.extract("https://example.com/w/ios-test-village"), "ios-test-village")
        XCTAssertNil(VillageCode.extract("no"))
        XCTAssertNil(VillageCode.extract("bad code!"))
    }

    func testMake() {
        let c = VillageCode.make()
        XCTAssertEqual(c.count, 16)
        XCTAssertTrue(VillageCode.isValid(c))
    }

    func testSpawnSpotIsInFront() {
        let s = SpawnSpots.allocate(playerX: 0, playerZ: 11, yaw: 0, colliders: [], count: 1)[0]
        XCTAssertEqual(s.x, 0, accuracy: 0.01)
        XCTAssertEqual(s.z, 6.8, accuracy: 0.01)
        let close = SpawnSpots.allocate(playerX: 0, playerZ: 11, yaw: 0, colliders: [], count: 1, reach: 0.5)[0]
        XCTAssertEqual(close.z, 8.9, accuracy: 0.01)
        XCTAssertEqual(SpawnSpots.allocate(playerX: 0, playerZ: 0, yaw: 0, colliders: [], count: 5).count, 5)
    }
}

final class RigDecodingTests: XCTestCase {
    func testCreationWithFullRigDecodes() throws {
        let json = """
        {
          "id": "abc-123",
          "name": "Ruby",
          "kind": "girl",
          "behavior": "walker",
          "facing": "front",
          "size": 1.8,
          "greeting": "Hi there!",
          "x": -2.5,
          "z": 4.0,
          "aspect": 0.8,
          "createdAt": 1700000000000,
          "googlyEyes": false,
          "rig": {
            "eyes": [{"c": [300, 250], "w": 80, "h": 60}, {"c": [700, 250], "w": 85, "h": 62}],
            "mouth": {"c": [500, 420], "w": 110, "h": 45, "open": true},
            "neck": [500, 520],
            "arms": [{"from": [320, 560], "to": [120, 620]}],
            "legs": [{"from": [420, 760], "to": [410, 960]}, {"from": [580, 760], "to": [590, 960]}],
            "wings": [],
            "tails": [{"from": [500, 740], "to": [500, 900]}],
            "floppy": [{"from": [250, 200], "to": [180, 380]}]
          }
        }
        """.data(using: .utf8)!
        let c = try JSONDecoder().decode(Creation.self, from: json)
        let rig = try XCTUnwrap(c.rig)
        XCTAssertEqual(rig.eyes.count, 2)
        XCTAssertEqual(rig.eyes[0].c, RigPoint(300, 250))
        XCTAssertEqual(rig.mouth?.open, true)
        XCTAssertEqual(rig.neck, RigPoint(500, 520))
        XCTAssertEqual(rig.arms.count, 1)
        XCTAssertEqual(rig.legs.count, 2)
        XCTAssertEqual(rig.tails.count, 1)
        XCTAssertEqual(rig.floppy.count, 1)
    }

    func testRigSanitizesMissingMalformedAndOutOfRangeFields() throws {
        let json = """
        {
          "id": "partial",
          "name": "Pebble",
          "kind": "blob",
          "behavior": "hopper",
          "facing": "front",
          "size": 1.2,
          "greeting": "Boing!",
          "x": 0,
          "z": 0,
          "aspect": 1,
          "createdAt": 1,
          "rig": {
            "eyes": [
              {"c": [-20, 1200], "w": 50, "h": 40},
              {"c": [100, 100], "w": 0, "h": 40},
              "bad"
            ],
            "mouth": {"c": [500, 500], "w": 60, "h": 20},
            "arms": [
              {"from": [100, 100], "to": [105, 105]},
              {"from": [100, 100], "to": [200, 200]}
            ]
          }
        }
        """.data(using: .utf8)!
        let c = try JSONDecoder().decode(Creation.self, from: json)
        let rig = try XCTUnwrap(c.rig)
        // Clamped to [0, 1000] and zero-width eye dropped.
        XCTAssertEqual(rig.eyes.count, 1)
        XCTAssertEqual(rig.eyes[0].c, RigPoint(0, 1000))
        // Missing mouth.open defaults to false.
        XCTAssertEqual(rig.mouth?.open, false)
        // Missing neck/legs/wings/tails/floppy default safely.
        XCTAssertNil(rig.neck)
        XCTAssertTrue(rig.legs.isEmpty)
        XCTAssertTrue(rig.wings.isEmpty)
        // Too-short bone (hypot <= 12) dropped; valid bone kept.
        XCTAssertEqual(rig.arms.count, 1)
    }

    func testCreationWithMissingOrBogusRigFallsBackToNil() throws {
        let noRig = """
        {"id":"old","name":"Old","kind":"cat","behavior":"walker","facing":"front","size":1.5,"greeting":"Meow","x":0,"z":0,"aspect":1,"createdAt":1}
        """.data(using: .utf8)!
        XCTAssertNil(try JSONDecoder().decode(Creation.self, from: noRig).rig)

        let bogusRig = """
        {"id":"bad","name":"Bad","kind":"cat","behavior":"walker","facing":"front","size":1.5,"greeting":"Meow","x":0,"z":0,"aspect":1,"createdAt":1,"rig":"not-a-dict"}
        """.data(using: .utf8)!
        XCTAssertNil(try JSONDecoder().decode(Creation.self, from: bogusRig).rig)
    }
}

final class LiftKeyingTests: XCTestCase {
    /// Synthetic lifted image: flat gray backdrop (140,140,140), thin white rim, colourful character inside.
    private func liftedSample(w: Int = 240, h: Int = 240) -> RGBAImage {
        var img = RGBAImage(width: w, height: h)
        let cx = Float(w) * 0.5, cy = Float(h) * 0.5
        for y in 0..<h {
            for x in 0..<w {
                let o = (y * w + x) * 4
                let d = hypotf(Float(x) - cx, Float(y) - cy)
                var r: UInt8 = 140, g: UInt8 = 140, b: UInt8 = 140
                if d < 64 { r = 248; g = 248; b = 248 } // thin white paper rim (2px)
                if d < 61 { r = 230; g = 85; b = 75 }   // red body
                if abs(d - 60) < 2 { r = 30; g = 28; b = 36 } // dark outline
                img.pixels[o] = r; img.pixels[o + 1] = g; img.pixels[o + 2] = b; img.pixels[o + 3] = 255
            }
        }
        return img
    }

    func testFillUnknownSmoothlyFillsMissingPixels() {
        let w = 16, h = 16
        var rgb = [Float](repeating: 0, count: w * h * 3)
        var known = [Float](repeating: 0, count: w * h)
        for y in 0..<h {
            for x in 0..<w where x < 4 {
                let i = y * w + x
                rgb[i * 3] = 200; rgb[i * 3 + 1] = 100; rgb[i * 3 + 2] = 50
                known[i] = 1
            }
        }
        Lift.fillUnknown(&rgb, known, w, h)
        let far = (8 * w + 15) * 3
        XCTAssertEqual(rgb[far], 200, accuracy: 1.0)
        XCTAssertEqual(rgb[far + 1], 100, accuracy: 1.0)
        XCTAssertEqual(rgb[far + 2], 50, accuracy: 1.0)
    }

    func testCutoutFromLiftedRemovesGrayBackdropAndRemapsRig() throws {
        let rig = Rig(
            eyes: [RigSpot(c: RigPoint(450, 450), w: 60, h: 50)],
            mouth: RigMouth(c: RigPoint(500, 550), w: 80, h: 30, open: true),
            neck: RigPoint(500, 620),
            arms: [], legs: [], wings: [], tails: [], floppy: []
        )
        let res = try XCTUnwrap(Lift.cutoutFromLifted(liftedSample(), rig: rig, alive: true))
        let img = res.cutout.image
        // Corner must be transparent, center opaque.
        XCTAssertEqual(img.pixels[3], 0)
        let mid = ((img.height / 2) * img.width + img.width / 2) * 4
        XCTAssertGreaterThan(img.pixels[mid + 3], 240)
        XCTAssertGreaterThan(img.pixels[mid], 180) // reddish center
        // Aspect ~1 for a circle.
        XCTAssertEqual(res.cutout.aspect, 1.0, accuracy: 0.15)
        // Rig point at center (500, 550) should remap cleanly into [0, 1000] with scaled width > original 80.
        let movedRig = try XCTUnwrap(res.rig)
        XCTAssertEqual(movedRig.eyes.count, 1)
        XCTAssertGreaterThan(movedRig.eyes[0].w, 60)
        XCTAssertGreaterThan(movedRig.mouth?.w ?? 0, 80)
    }

    func testCutoutFromLiftedRejectsEmptyGrayImage() {
        var gray = RGBAImage(width: 120, height: 120, fill: 140)
        for i in stride(from: 3, to: gray.pixels.count, by: 4) { gray.pixels[i] = 255 }
        XCTAssertNil(Lift.cutoutFromLifted(gray, rig: nil))
    }

    func testCutoutFromScribbleCutsOutCrayonStrokes() throws {
        let w = 200, h = 200
        var img = RGBAImage(width: w, height: h)
        for y in 0..<h {
            for x in 0..<w {
                let o = (y * w + x) * 4
                let paper = UInt8(225 + (x * 15) / w)
                var r = paper, g = paper, b = UInt8(max(0, Int(paper) - 8))
                // Draw a dense overlapping crayon scribble patch in the center.
                let dx = Float(x - 100), dy = Float(y - 100)
                let dist = hypotf(dx, dy)
                if dist < 52 && (Int(dx + dy + 200) % 10 < 6 || Int(dx - dy + 200) % 10 < 6) {
                    r = 40; g = 130; b = 220
                }
                img.pixels[o] = r; img.pixels[o + 1] = g; img.pixels[o + 2] = b; img.pixels[o + 3] = 255
            }
        }
        let res = try XCTUnwrap(Lift.cutoutFromScribble(img))
        XCTAssertEqual(res.rig, .empty)
        let c = res.cutout.image
        XCTAssertGreaterThan(c.pixels[((c.height / 2) * c.width + c.width / 2) * 4 + 3], 200)
        XCTAssertEqual(c.pixels[3], 0)
    }

    func testAsPaperBrightensAndAddsWhiteBorder() {
        var dim = RGBAImage(width: 64, height: 64, fill: 120)
        for i in stride(from: 3, to: dim.pixels.count, by: 4) { dim.pixels[i] = 255 }
        let paper = MagicHelpers.asPaper(dim)
        XCTAssertEqual(paper.pixels[0], 255)
        XCTAssertEqual(paper.pixels[1], 255)
        let center = (32 * 64 + 32) * 4
        XCTAssertGreaterThan(paper.pixels[center], 200)
    }
}

final class PuppetBuildTests: XCTestCase {
    /// Synthetic cutout of a simple person: head, torso, two arms, two legs.
    private func personCutout(w: Int = 160, h: Int = 200) -> RGBAImage {
        var img = RGBAImage(width: w, height: h)
        func fillRect(_ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int, _ r: UInt8, _ g: UInt8, _ b: UInt8) {
            for y in max(0, y0)..<min(h, y1) {
                for x in max(0, x0)..<min(w, x1) {
                    let o = (y * w + x) * 4
                    img.pixels[o] = r; img.pixels[o + 1] = g; img.pixels[o + 2] = b; img.pixels[o + 3] = 255
                }
            }
        }
        func fillDisc(_ cx: Float, _ cy: Float, _ rad: Float, _ r: UInt8, _ g: UInt8, _ b: UInt8) {
            for y in 0..<h {
                for x in 0..<w where hypotf(Float(x) - cx, Float(y) - cy) <= rad {
                    let o = (y * w + x) * 4
                    img.pixels[o] = r; img.pixels[o + 1] = g; img.pixels[o + 2] = b; img.pixels[o + 3] = 255
                }
            }
        }
        // Hair cap & head
        fillDisc(80, 42, 28, 240, 200, 170)
        fillDisc(80, 28, 24, 90, 50, 30)
        // Torso
        fillRect(58, 66, 102, 138, 70, 140, 220)
        // Arms
        fillRect(20, 74, 60, 90, 70, 140, 220)
        fillRect(100, 74, 140, 90, 70, 140, 220)
        // Legs
        fillRect(60, 136, 76, 190, 50, 70, 130)
        fillRect(84, 136, 100, 190, 50, 70, 130)
        return img
    }

    private func personRig() -> Rig {
        Rig(
            eyes: [RigSpot(c: RigPoint(440, 210), w: 70, h: 60), RigSpot(c: RigPoint(560, 210), w: 70, h: 60)],
            mouth: RigMouth(c: RigPoint(500, 275), w: 110, h: 45, open: true),
            neck: RigPoint(500, 340),
            arms: [RigBone(from: RigPoint(380, 400), to: RigPoint(140, 410)), RigBone(from: RigPoint(620, 400), to: RigPoint(860, 410))],
            legs: [RigBone(from: RigPoint(425, 690), to: RigPoint(425, 940)), RigBone(from: RigPoint(575, 690), to: RigPoint(575, 940))],
            wings: [],
            tails: [],
            floppy: []
        )
    }

    func testUndoVillageLightMapsExtremesAndDimsMidtones() {
        let black = Puppet.undoVillageLight(0, 0, 0)
        XCTAssertEqual(black.0, 0); XCTAssertEqual(black.1, 0); XCTAssertEqual(black.2, 0)
        let white = Puppet.undoVillageLight(255, 255, 255)
        XCTAssertEqual(white.0, 255); XCTAssertEqual(white.1, 255); XCTAssertEqual(white.2, 255)
        let mid = Puppet.undoVillageLight(200, 140, 100)
        XCTAssertLessThan(mid.0, 200)
        XCTAssertGreaterThan(mid.0, 100)
    }

    func testBuildPuppetCreatesBonesPaintedBackAndLiveSkinning() {
        let cut = personCutout()
        let rig = personRig()
        let p = Puppet.build(image: cut, rig: rig, options: PuppetOptions(facing: "front", resolution: 48, textureSize: 256))

        XCTAssertGreaterThan(p.vertexCount, 200)
        XCTAssertEqual(p.positions.count, p.vertexCount * 3)
        XCTAssertEqual(p.quats.count, p.vertexCount * 4)
        XCTAssertEqual(p.outline.count, p.vertexCount * 4)
        XCTAssertFalse(p.indices.isEmpty)
        XCTAssertTrue(p.hasBack)
        XCTAssertEqual(p.texture.width, p.texture.height * 2 * 160 / 200, accuracy: 4)
        XCTAssertNotNil(p.eyes)
        XCTAssertNotNil(p.jaw)
        XCTAssertTrue(p.bones.contains { $0.role == .body })
        XCTAssertTrue(p.bones.contains { $0.role == .head })
        XCTAssertEqual(p.bones.filter { $0.role == .arm }.count, 2)
        XCTAssertEqual(p.bones.filter { $0.role == .leg }.count, 2)
        for b in p.bones {
            XCTAssertGreaterThanOrEqual(b.freedom, 0.12)
            XCTAssertLessThanOrEqual(b.freedom, 1.0)
        }

        // Skin with a pose change and confirm vertices move cleanly without NaNs.
        let before = p.positions
        let v0 = p.version
        if let arm = p.bones.first(where: { $0.role == .arm }) {
            arm._turn = 0.8
            arm._fold = 0.4
        }
        p.blink = 0.9
        p.jawOpen = 0.6
        p.bend = 0.1
        p.skin()

        XCTAssertEqual(p.version, v0 + 1)
        var maxDelta: Float = 0
        for i in 0..<p.positions.count {
            XCTAssertTrue(p.positions[i].isFinite)
            maxDelta = max(maxDelta, abs(p.positions[i] - before[i]))
        }
        XCTAssertGreaterThan(maxDelta, 0.05)
        for i in 0..<p.outline.count { XCTAssertTrue(p.outline[i].isFinite) }
    }

    func testSideFacingPuppetHasNoPaintedBack() {
        let p = Puppet.build(image: personCutout(), rig: personRig(), options: PuppetOptions(facing: "right", resolution: 40, textureSize: 200))
        XCTAssertFalse(p.hasBack)
        XCTAssertLessThan(p.texture.width, p.texture.height)
    }

    func testVillageBehaviourHelpers() {
        // flatteringYaw keeps resting front characters facing near the camera.
        let y = Creatures.flatteringYaw(Float.pi, toCamera: 0, facing: "front", resting: true)
        XCTAssertEqual(abs(y), 0, accuracy: 0.7)
        // homeOf is deterministic for the same creation id.
        let c = Creation(id: "fixed-id", name: "A", kind: "cat", behavior: "walker", facing: "front", size: 1.5, greeting: "Hi", x: 0, z: 5, aspect: 1, createdAt: 1, rig: .empty)
        let h1 = Creatures.homeOf(c, colliders: [], crowd: 10)
        let h2 = Creatures.homeOf(c, colliders: [], crowd: 10)
        XCTAssertEqual(h1, h2)
        XCTAssertGreaterThan(simd_distance(SIMD2(h1.x, h1.z), SIMD2(0, 5)), 1.5)
    }
}

final class AdventureTests: XCTestCase {
    func testBlankPaperAndSingleDot() {
        var paper = RGBAImage(width: 96, height: 96, fill: 255)
        XCTAssertNil(Lift.cutoutFromSketch(paper))
        paper.pixels[0] = 0
        XCTAssertNotNil(Lift.cutoutFromSketch(paper))
    }

    func testEveryRouteAndTimedReplay() throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        for theme in ThemeAsset.ids {
            let props = ThemeAsset.load(theme).colliders
            XCTAssertFalse(props.isEmpty)
            let trail = StarTrail(world: theme, props: props, store: store)
            let player = Player()
            let controls = Controls()
            player.routes = WalkRoutes(props: props)
            for (i, stop) in trail.stops.enumerated() {
                player.setWalkTarget(x: stop.point.x, z: stop.point.y)
                for frame in 1...1200 {
                    player.update(dt: 1 / 60, t: Float(frame) / 60, now: Double(frame) / 60,
                                  controls: controls, colliders: props, allowInput: true)
                    if trail.nearby(player.pos) == i { break }
                }
                XCTAssertEqual(trail.nearby(player.pos), i, theme)
                if stop.action != .visit {
                    XCTAssertNil(trail.collect(pos: player.pos, jumping: false, waving: false, now: 0))
                }
                XCTAssertNotNil(trail.collect(pos: player.pos, jumping: stop.action == .jump,
                                              waving: stop.action == .wave, now: 0))
            }
            XCTAssertTrue(trail.buddy)
            trail.toggleTrial(now: 0)
            trail.toggleTrial(now: 1)
            XCTAssertTrue(trail.complete)
            for time in [8.8, 13.5] {
                trail.toggleTrial(now: 0)
                for s in trail.stops {
                    _ = trail.collect(pos: SIMD3(s.point.x, 0, s.point.y), jumping: true, waving: true, now: time)
                }
            }
            let restored = StarTrail(world: theme, props: props, store: store)
            XCTAssertTrue(restored.buddy)
            XCTAssertEqual(restored.best, 8.8, accuracy: 0.01)
        }
    }
}

final class ArchiveTests: XCTestCase {
    private let drawing = #"{"id":"friend","name":"Pogo","kind":"doodle","behavior":"hopper","facing":"front","size":1.7,"greeting":"Hi","x":0,"z":1,"aspect":1,"createdAt":123}"#

    func testPagePreservesOpaqueCursorAndFinalPage() throws {
        let data = Data(#"{"creations":[\#(drawing)],"next":"abc-5"}"#.utf8)
        let page = try JSONDecoder().decode(API.ArchivePage.self, from: data)
        XCTAssertEqual(page.creations.first?.name, "Pogo")
        XCTAssertEqual(page.next, "abc-5")
        let last = try JSONDecoder().decode(API.ArchivePage.self, from: Data(#"{"creations":[],"next":null}"#.utf8))
        XCTAssertNil(last.next)
        XCTAssertTrue(last.creations.isEmpty)
    }

    func testActivationWithAndWithoutDisplacement() throws {
        let data = Data(#"{"creation":\#(drawing),"archivedId":"previous"}"#.utf8)
        let swap = try JSONDecoder().decode(API.Activation.self, from: data)
        XCTAssertEqual(swap.creation.id, "friend")
        XCTAssertEqual(swap.archivedId, "previous")
        let freeSpace = Data(#"{"creation":\#(drawing),"archivedId":null}"#.utf8)
        XCTAssertNil(try JSONDecoder().decode(API.Activation.self, from: freeSpace).archivedId)
    }
}
