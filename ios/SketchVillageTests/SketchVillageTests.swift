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
        let c = VillageCode.make(from: "Maya’s Village")
        XCTAssertTrue(c.hasPrefix("maya-s-village-"))
        XCTAssertTrue(VillageCode.isValid(c))
        XCTAssertTrue(VillageCode.make(from: "!").hasPrefix("village-"))
    }

    func testSpawnSpotIsInFront() {
        let s = SpawnSpots.allocate(playerX: 0, playerZ: 11, yaw: 0, colliders: [], count: 1)[0]
        XCTAssertEqual(s.x, 0, accuracy: 0.01)
        XCTAssertEqual(s.z, 6, accuracy: 0.01)
        XCTAssertEqual(SpawnSpots.allocate(playerX: 0, playerZ: 0, yaw: 0, colliders: [], count: 5).count, 5)
    }
}
