import Foundation
import simd

/// Port of src/cartoon.ts using the material mapping of createMatRec() in the
/// web bridge:
///  - plush body (MeshToon + "sketch-cartoon-body-plush")  → sv_clay kind 3 with the cutout map
///  - toon toys / cheeks / wheels (MeshToon)               → sv_clay kind 4
///  - body ink outline ("sketch-cartoon-body-outline-v2")  → sv_unlit_opaque outlineMode 2, front culling
///  - thin rim ("sketch-cartoon-outline-v1")               → sv_unlit_opaque outlineMode 1, front culling
///  - eyes (MeshBasic vertexColors)                        → sv_unlit_opaque outlineMode 0
///  - contact shadow (MeshBasic transparent + map)         → sv_unlit_transparent
enum Cartoon {
    private static let nonLiving = try! NSRegularExpression(pattern: #"\b(car|truck|train|bus|sleigh|sled|bike|bicycle|tractor|boat|ship|vehicle|scooter|taxi|wagon|van|jeep|ambulance|firetruck|plane|airplane|jet|rocket|helicopter|ufo|house|home|castle|building|tower|cabin|cottage|igloo|barn|tree|pine|flower|sunflower|plant|cactus|mushroom|star|snowflake|moon|sun|cloud|rainbow|mountain|present|gift|candy ?cane|ornament|stocking|wreath|bell|candle|cake|cookie|cupcake|donut|pizza|ice ?cream|pie|bread|apple|fruit|banana|(?:foot|basket|base|snow|beach)?ball|balloon|kite|heart|snow ?globe|hat|mitten|boot|shoe|crown|sword|shield|chair|table|bed|book|lamp|clock|drum|guitar|piano|flag|sign|fence|bridge|rock|stone|gem|crystal|diamond)\b"#, options: .caseInsensitive)
    private static let wheeled = try! NSRegularExpression(pattern: #"\b(car|truck|train|bus|bike|bicycle|tractor|scooter|taxi|wagon|van|jeep|ambulance|firetruck|race ?car|skateboard|roller ?skate)\b"#, options: .caseInsensitive)
    private static let nonWheeledVehicle = try! NSRegularExpression(pattern: #"\b(boat|ship|sleigh|sled|canoe|kayak|submarine|raft|yacht|sailboat|rocket|plane|airplane|jet|helicopter|ufo)\b"#, options: .caseInsensitive)
    private static let noFeet = try! NSRegularExpression(pattern: #"\b(snake|worm|snail|slug|fish|whale|dolphin|shark|octopus|jellyfish|ghost|mermaid|caterpillar|seal|walrus)\b"#, options: .caseInsensitive)
    private static let noWings = try! NSRegularExpression(pattern: #"\b(ghost|witch|wizard|superhero|santa|reindeer|balloon|cloud|star|snowflake)\b"#, options: .caseInsensitive)

    private static func test(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    static func isLiving(_ kind: String, _ behavior: String) -> Bool {
        behavior != "vehicle" && !test(nonLiving, kind)
    }
    static func hasWheels(_ kind: String, _ behavior: String) -> Bool {
        !test(nonWheeledVehicle, kind) && (behavior == "vehicle" || test(wheeled, kind))
    }
    static func hasFeet(_ kind: String, _ behavior: String) -> Bool {
        (behavior == "walker" || behavior == "hopper") && isLiving(kind, behavior) && !test(noFeet, kind)
    }
    static func hasWings(_ kind: String, _ behavior: String) -> Bool {
        behavior == "flyer" && isLiving(kind, behavior) && !test(noWings, kind)
    }

    static let toyPalette: [(hex: String, rgb: SIMD3<Float>)] = [
        ("#e85d56", SIMD3(232, 93, 86)), ("#f2913d", SIMD3(242, 145, 61)), ("#f4c44e", SIMD3(244, 196, 78)),
        ("#52b788", SIMD3(82, 183, 136)), ("#4da8da", SIMD3(77, 168, 218)), ("#7b6fe0", SIMD3(123, 111, 224)),
        ("#ec7fa9", SIMD3(236, 127, 169)), ("#9c6b4e", SIMD3(156, 107, 78)), ("#535b78", SIMD3(83, 91, 120)),
        ("#f5e6d3", SIMD3(245, 230, 211)),
    ]

    static func paletteIndex(_ rgb: SIMD3<Float>, avoidCream: Bool) -> Int {
        var best = 0
        var bestD = Float.infinity
        for i in 0..<(avoidCream ? toyPalette.count - 1 : toyPalette.count) {
            let d = simd_distance_squared(rgb, toyPalette[i].rgb)
            if d < bestD { bestD = d; best = i }
        }
        return best
    }
}

/// Shared GPU resources for every creature (getShared() in cartoon.ts).
final class CartoonResources {
    let renderer: SVRenderer
    let sphere: (mesh: Int32, geo: MeshGeometry)
    let lowSphere: Int32
    let eyeBase: Int32
    let eyePupil: Int32
    let mouthMesh: Int32
    let wheel: Int32
    let shadowPlane: Int32
    let paperPlane: Int32
    let outlineMat: Int32
    let bodyOutlineMat: Int32
    let vertexBasicMat: Int32
    let cheekMat: Int32
    let wheelMat: Int32
    let shadowMat: Int32
    let flyerShadowMat: Int32
    let toyMats: [Int32]
    let wingMats: [Int32]
    let glowTexture: Int32
    private let shadowTexture: Int32
    let theme: ThemeAsset
    private var all: (meshes: [Int32], mats: [Int32], tex: [Int32]) = ([], [], [])

    init(renderer r: SVRenderer, theme: ThemeAsset) {
        renderer = r
        self.theme = theme
        let sphereGeo = Primitives.sphere(widthSegments: 10, heightSegments: 8)
        sphere = (MeshUtil.upload(sphereGeo.geoData(vertexColors: false), lit: true, renderer: r), sphereGeo)
        lowSphere = MeshUtil.upload(Primitives.sphere(widthSegments: 7, heightSegments: 5).geoData(vertexColors: false), lit: true, renderer: r)
        let s108 = Primitives.sphere(widthSegments: 10, heightSegments: 8)
        let base = MeshGeometry.merged([
            s108.painted("#2b233a", position: SIMD3(0, 0, -0.05), scale: SIMD3(1.14, 1.24, 0.34)),
            s108.painted("#f8f9ff", scale: SIMD3(1.0, 1.12, 0.54)),
        ])
        eyeBase = MeshUtil.upload(base.geoData(vertexColors: true), lit: false, renderer: r)
        let pupil = MeshGeometry.merged([
            s108.painted("#191628", position: SIMD3(0, 0, 0.36), scale: SIMD3(0.52, 0.58, 0.32)),
            Primitives.sphere(widthSegments: 7, heightSegments: 5).painted("#ffffff", position: SIMD3(0.17, 0.22, 0.56), scale: SIMD3(0.21, 0.21, 0.14)),
            Primitives.sphere(widthSegments: 6, heightSegments: 4).painted("#ffffff", position: SIMD3(-0.15, -0.14, 0.54), scale: SIMD3(0.095, 0.095, 0.08)),
        ])
        eyePupil = MeshUtil.upload(pupil.geoData(vertexColors: true), lit: false, renderer: r)
        let s1410 = Primitives.sphere(widthSegments: 14, heightSegments: 10)
        let mouthGeo = MeshGeometry.merged([
            s1410.painted("#191222", position: SIMD3(0, 0, -0.06), scale: SIMD3(1.16, 1.16, 0.2)),
            s1410.painted("#6d1f33", position: .zero, scale: SIMD3(0.98, 0.96, 0.22)),
            s108.painted("#ff8fa3", position: SIMD3(0, -0.46, 0.06), scale: SIMD3(0.58, 0.42, 0.2)),
        ])
        mouthMesh = MeshUtil.upload(mouthGeo.geoData(vertexColors: true), lit: false, renderer: r)
        let rx = M.rotationX(.pi / 2)
        let wheelGeo = MeshGeometry.merged([
            Primitives.cylinder(radiusTop: 1, radiusBottom: 1, height: 0.56, radialSegments: 12).applying(rx).painted("#2c2838"),
            Primitives.cylinder(radiusTop: 0.56, radiusBottom: 0.56, height: 0.62, radialSegments: 10).applying(rx).painted("#faf4ea"),
            Primitives.box(width: 0.92, height: 0.18, depth: 0.66).painted("#ff7a6b"),
        ])
        wheel = MeshUtil.upload(wheelGeo.geoData(vertexColors: true), lit: true, renderer: r)
        shadowPlane = MeshUtil.upload(Primitives.groundPlane().geoData(vertexColors: false), lit: false, renderer: r)
        paperPlane = MeshUtil.upload(Primitives.uprightPlane().geoData(vertexColors: false), lit: false, renderer: r)

        let sh = ProceduralTextures.contactShadow
        shadowTexture = sh.pixels.withUnsafeBufferPointer { r.createTexture(withRGBA: $0.baseAddress!, width: Int32(sh.width), height: Int32(sh.height), srgb: false) }
        let gl = ProceduralTextures.glow
        glowTexture = gl.pixels.withUnsafeBufferPointer { r.createTexture(withRGBA: $0.baseAddress!, width: Int32(gl.width), height: Int32(gl.height), srgb: false) }

        outlineMat = CartoonResources.unlit(r, theme, blend: "opaque", outlineMode: 1, tint: SIMD4(SVColor.linear("#2b233a"), 1), culling: .front)
        bodyOutlineMat = CartoonResources.unlit(r, theme, blend: "opaque", outlineMode: 2, tint: SIMD4(SVColor.linear("#17111f"), 1), culling: .front)
        vertexBasicMat = CartoonResources.unlit(r, theme, blend: "opaque", outlineMode: 0, tint: SIMD4(1, 1, 1, 1), culling: .back)
        let pink = SVColor.linear("#ff8fab")
        cheekMat = CartoonResources.clay(r, theme, kind: 4, color: pink, emissive: pink * 0.18)
        wheelMat = CartoonResources.clay(r, theme, kind: 4, color: SIMD3(1, 1, 1), emissive: .zero)
        shadowMat = CartoonResources.unlit(r, theme, blend: "transparent", outlineMode: 0, tint: SIMD4(1, 1, 1, 1), culling: .back,
                                           texture: shadowTexture, depthWrite: false, polygonOffset: SIMD2(-1, 0))
        flyerShadowMat = CartoonResources.unlit(r, theme, blend: "transparent", outlineMode: 0, tint: SIMD4(1, 1, 1, 0.55), culling: .back,
                                                texture: shadowTexture, depthWrite: false, polygonOffset: SIMD2(-1, 0))
        toyMats = Cartoon.toyPalette.map { p in
            let c = SVColor.linear(p.hex)
            return CartoonResources.clay(r, theme, kind: 4, color: c, emissive: c * 0.08)
        }
        wingMats = Cartoon.toyPalette.map { p in
            let c = SVColor.linear(p.hex) + (SIMD3<Float>(1, 1, 1) - SVColor.linear(p.hex)) * 0.42
            return CartoonResources.clay(r, theme, kind: 4, color: c, emissive: c * 0.14)
        }
        all.meshes = [sphere.mesh, lowSphere, eyeBase, eyePupil, mouthMesh, wheel, shadowPlane, paperPlane]
        all.mats = [outlineMat, bodyOutlineMat, vertexBasicMat, cheekMat, wheelMat, shadowMat, flyerShadowMat] + toyMats + wingMats
        all.tex = [shadowTexture, glowTexture]
    }

    func destroy() {
        all.mats.forEach { renderer.destroyMaterialInstance($0) }
        all.meshes.forEach { renderer.destroyMesh($0) }
        all.tex.forEach { renderer.destroyTexture($0) }
        all = ([], [], [])
    }

    /// sv_clay instance as createMatRec() builds it for a lit three.js material.
    static func clay(_ r: SVRenderer, _ theme: ThemeAsset, kind: Float, color: SIMD3<Float>, emissive: SIMD3<Float>,
                     texture: Int32 = -1, roughness: Float = 1) -> Int32 {
        let mi = r.createMaterialInstance("sv_clay")
        r.material(mi, setCulling: .back)
        r.material(mi, setDepthWrite: true)
        r.material(mi, setDepthCulling: true)
        r.material(mi, setFloat: kind, forName: "kind")
        r.material(mi, setFloat: 2, forName: "aoMode")
        r.material(mi, setFloat: 0, forName: "swayAmp")
        r.material(mi, setFloat: roughness, forName: "roughnessValue")
        r.material(mi, setFloat: 0, forName: "metalnessValue")
        r.material(mi, setFloat: 0, forName: "envMapIntensity")
        r.material(mi, setFloat: 1, forName: "useFog")
        r.material(mi, setFloat: theme.snowCaps ? 1 : 0, forName: "isSnow")
        r.material(mi, setTexture: texture, forName: "map")
        r.material(mi, setFloat: texture >= 0 ? 1 : 0, forName: "useMap")
        r.material(mi, setFloat2: SIMD2(1, 1), forName: "mapRepeat")
        for key in ThemeAsset.clayThemeParams { if let v = theme.lighting[key] { r.material(mi, setFloat3: v, forName: key) } }
        r.material(mi, setFloat4: SIMD4(color, 1), forName: "baseColor")
        r.material(mi, setFloat3: emissive, forName: "emissive")
        return mi
    }

    /// sv_unlit_* instance for a MeshBasicMaterial.
    static func unlit(_ r: SVRenderer, _ theme: ThemeAsset, blend: String, outlineMode: Float, tint: SIMD4<Float>, culling: SVCulling,
                      texture: Int32 = -1, depthWrite: Bool = true, useFog: Bool = true, polygonOffset: SIMD2<Float>? = nil) -> Int32 {
        let mi = r.createMaterialInstance("sv_unlit_\(blend)")
        r.material(mi, setCulling: culling)
        r.material(mi, setDepthWrite: depthWrite)
        r.material(mi, setDepthCulling: true)
        if let po = polygonOffset { r.material(mi, setPolygonOffsetFactor: po.x, units: po.y) }
        r.material(mi, setFloat: outlineMode, forName: "outlineMode")
        r.material(mi, setTexture: texture, forName: "map")
        r.material(mi, setFloat: texture >= 0 ? 1 : 0, forName: "useMap")
        r.material(mi, setFloat: useFog ? 1 : 0, forName: "useFog")
        r.material(mi, setFloat3: theme.lighting["fogColor"] ?? .zero, forName: "fogColor")
        r.material(mi, setFloat4: tint, forName: "tint")
        return mi
    }
}

/// Node-based cartoon rig (CartoonRig in cartoon.ts).
final class CartoonRig {
    struct Eye { var group: Int32; var pupil: Int32; var pos: SIMD3<Float>; var rotY: Float; var radius: Float
        var anchor: SIMD3<Float>; var outward: SIMD3<Float>; var right: SIMD3<Float>; var pupilXY = SIMD2<Float>(0, 0) }
    struct Foot { var group: Int32; var base: SIMD3<Float>; var phaseOffset: Float; var strideZ: Bool; var strideSign: Float }
    struct Wing { var pivot: Int32; var pos: SIMD3<Float>; var side: Float; var flapZ: Bool; var baseAngle: Float }
    struct Wheel { var group: Int32; var pos: SIMD3<Float>; var spinZ: Bool; var spinDir: Float; var angle: Float = 0 }

    let rig: Int32
    let bodyGroup: Int32
    let bodyMesh: Int32
    let outlineMesh: Int32
    var faceGroup: Int32 = -1
    var limbGroup: Int32 = -1
    var wingGroup: Int32 = -1
    private(set) var shadow: Int32 = -1
    private(set) var shadowBaseScale = SIMD2<Float>(1, 1)
    let bodyLift: Float
    var eyes: [Eye] = []
    var feet: [Foot] = []
    var wings: [Wing] = []
    var wheels: [Wheel] = []
    var outlineVisible = true, faceVisible = true, limbVisible = true, castShadowOn = true
    var nextBlinkAt: Double
    var blinkT: Float = 0
    var doubleBlink = false

    private let r: SVRenderer

    /// buildCartoonRig(): `pivot` is the creature's pivot node, `root` its root (for the shadow).
    init(data: Creation, res: CartoonResources, bodyMeshId: Int32, bodyMat: Int32, bodyBox: (SIMD3<Float>, SIMD3<Float>),
         anatomy a: BodyAnatomy, pivot: Int32, root: Int32, now: Double) {
        r = res.renderer
        let living = Cartoon.isLiving(data.kind, data.behavior)
        let wantFeet = Cartoon.hasFeet(data.kind, data.behavior)
        let wantWings = Cartoon.hasWings(data.kind, data.behavior)
        let wantWheels = Cartoon.hasWheels(data.kind, data.behavior)
        bodyLift = wantWheels ? 0.10 : wantFeet ? 0.055 : 0
        nextBlinkAt = now + 1.8 + Double.random(in: 0..<3.5)

        rig = r.createNode(withParent: pivot)
        r.setNode(rig, localTransform: M.scale(SIMD3(repeating: data.size)))
        bodyGroup = r.createNode(withParent: rig)
        r.setNode(bodyGroup, localTransform: M.translation(SIMD3(0, bodyLift, 0)))
        bodyMesh = r.createNode(withParent: bodyGroup)
        r.attachRenderable(toNode: bodyMesh, mesh: bodyMeshId, material: bodyMat, castShadows: true, receiveShadows: false,
                           culling: true, priority: 4, boxCenter: bodyBox.0, boxHalfExtent: bodyBox.1 + SIMD3(repeating: 0.25))
        outlineMesh = r.createNode(withParent: bodyGroup)
        r.attachRenderable(toNode: outlineMesh, mesh: bodyMeshId, material: res.bodyOutlineMat, castShadows: false, receiveShadows: false,
                           culling: true, priority: 4, boxCenter: bodyBox.0, boxHalfExtent: bodyBox.1 + SIMD3(repeating: 0.15))

        func renderable(_ parent: Int32, _ mesh: Int32, _ mat: Int32, _ m: float4x4, box: Float = 1.5) -> Int32 {
            let n = r.createNode(withParent: parent)
            r.setNode(n, localTransform: m)
            r.attachRenderable(toNode: n, mesh: mesh, material: mat, castShadows: false, receiveShadows: false, culling: true,
                               priority: 4, boxCenter: .zero, boxHalfExtent: SIMD3(repeating: box))
            return n
        }
        func group(_ parent: Int32, _ m: float4x4 = M.identity) -> Int32 {
            let n = r.createNode(withParent: parent)
            r.setNode(n, localTransform: m)
            return n
        }
        func makeEye(_ pos: SIMD3<Float>, _ rotY: Float, _ radius: Float) -> Eye {
            let g = group(faceGroup, M.compose(position: pos, rotation: SIMD3(0, rotY, 0), scale: SIMD3(repeating: radius)))
            _ = renderable(g, res.eyeBase, res.vertexBasicMat, M.identity)
            let pp = group(g)
            _ = renderable(pp, res.eyePupil, res.vertexBasicMat, M.identity)
            let c = cos(rotY), s = sin(rotY)
            return Eye(group: g, pupil: pp, pos: pos, rotY: rotY, radius: radius, anchor: SIMD3(pos.x, pos.y + bodyLift, pos.z),
                       outward: SIMD3(s, 0, c), right: SIMD3(c, 0, -s))
        }
        func cheek(_ x: Float, _ y: Float, _ z: Float, _ rotY: Float, _ radius: Float) {
            _ = renderable(faceGroup, res.lowSphere, res.cheekMat,
                           M.compose(position: SIMD3(x, y, z), rotation: SIMD3(0, rotY, 0), scale: SIMD3(radius * 0.85, radius * 0.48, radius * 0.28)))
        }

        if living && data.googlyEyes != false {
            faceGroup = group(bodyGroup)
            if data.facing == "front" {
                let (left, right, radius) = a.frontEyes
                eyes.append(makeEye(SIMD3(left.x, left.y, left.z + radius * 0.12), -0.08, radius))
                eyes.append(makeEye(SIMD3(right.x, right.y, right.z + radius * 0.12), 0.08, radius))
                let cheekY = max(0.18, left.y - radius * 1.15)
                let off = radius * 0.55
                cheek(left.x - off, cheekY, left.z * 0.92 + radius * 0.06, -0.22, radius)
                cheek(right.x + off, cheekY, right.z * 0.92 + radius * 0.06, 0.22, radius)
            } else {
                let dir: Float = data.facing == "right" ? 1 : -1
                let se = data.facing == "right" ? a.sideEyeRight : a.sideEyeLeft
                let rr = se.radius
                let rotFront = dir * 0.24, rotBack = Float.pi - dir * 0.24
                eyes.append(makeEye(SIMD3(se.p.x, se.p.y, se.p.z + rr * 0.12), rotFront, rr))
                eyes.append(makeEye(SIMD3(se.p.x, se.p.y, -se.p.z - rr * 0.12), rotBack, rr))
                let cheekY = max(0.18, se.p.y - rr * 1.12)
                let cheekX = se.p.x - dir * rr * 0.38
                cheek(cheekX, cheekY, se.p.z * 0.94 + rr * 0.05, rotFront * 0.6, rr)
                cheek(cheekX, cheekY, -se.p.z * 0.94 - rr * 0.05, .pi - rotFront * 0.6, rr)
            }
        }

        func foot(_ parent: Int32, _ mat: Int32, front: Bool, at p: SIMD3<Float>) -> Int32 {
            let g = group(parent, M.translation(p))
            let s: SIMD3<Float> = front ? SIMD3(0.068, 0.048, 0.092) : SIMD3(0.092, 0.048, 0.068)
            _ = renderable(g, res.sphere.mesh, mat, M.scale(s))
            _ = renderable(g, res.sphere.mesh, res.outlineMat, M.scale(s * 1.14))
            return g
        }
        if wantFeet {
            limbGroup = group(rig)
            let footMat = res.toyMats[Cartoon.paletteIndex(a.dominantRgb, avoidCream: true)]
            let footY: Float = 0.046
            if data.facing == "front" {
                let span = max(0.085, min(0.22, a.bottom.width * 0.28))
                let cx = a.bottom.centerX
                for (x, po) in [(cx - span, Float(0)), (cx + span, Float.pi)] {
                    let p = SIMD3(x, footY, 0.02)
                    feet.append(Foot(group: foot(limbGroup, footMat, front: true, at: p), base: p, phaseOffset: po, strideZ: true, strideSign: 1))
                }
            } else {
                let dir: Float = data.facing == "right" ? 1 : -1
                let cx = a.bottom.centerX
                let spreadZ = max(0.06, min(0.11, a.bottom.z * 0.55))
                if a.width > 1.15 {
                    let spreadX = max(0.14, min(0.32, a.bottom.width * 0.30))
                    let coords: [(Float, Float, Float)] = [(cx + dir * spreadX, spreadZ, 0), (cx + dir * spreadX, -spreadZ, .pi),
                                                           (cx - dir * spreadX, spreadZ, .pi), (cx - dir * spreadX, -spreadZ, 0)]
                    for (fx, fz, po) in coords {
                        let p = SIMD3(fx, footY, fz)
                        feet.append(Foot(group: foot(limbGroup, footMat, front: false, at: p), base: p, phaseOffset: po, strideZ: false, strideSign: dir))
                    }
                } else {
                    for (fz, po) in [(spreadZ, Float(0)), (-spreadZ, Float.pi)] {
                        let p = SIMD3(cx + dir * 0.02, footY, fz)
                        feet.append(Foot(group: foot(limbGroup, footMat, front: false, at: p), base: p, phaseOffset: po, strideZ: false, strideSign: dir))
                    }
                }
            }
        }

        if wantWings {
            wingGroup = group(bodyGroup)
            let wingMat = res.wingMats[Cartoon.paletteIndex(a.dominantRgb, avoidCream: false)]
            for side: Float in [-1, 1] {
                if data.facing == "front" {
                    let anchorX = side < 0 ? a.mid.minX + 0.02 : a.mid.maxX - 0.02
                    let pos = SIMD3(anchorX, a.mid.y, -a.mid.z * 0.15)
                    let pivotN = group(wingGroup, M.translation(pos))
                    _ = renderable(pivotN, res.sphere.mesh, wingMat, M.compose(position: SIMD3(side * 0.125, 0, 0), scale: SIMD3(0.16, 0.08, 0.036)))
                    _ = renderable(pivotN, res.sphere.mesh, res.outlineMat, M.compose(position: SIMD3(side * 0.125, 0, 0), scale: SIMD3(0.16 * 1.13, 0.08 * 1.16, 0.036 * 1.25)))
                    wings.append(Wing(pivot: pivotN, pos: pos, side: side, flapZ: true, baseAngle: side * 0.15))
                } else {
                    let pos = SIMD3(a.mid.centerX, a.mid.y, side * (a.mid.z * 0.78))
                    let pivotN = group(wingGroup, M.translation(pos))
                    _ = renderable(pivotN, res.sphere.mesh, wingMat, M.compose(position: SIMD3(0, 0, side * 0.125), scale: SIMD3(0.105, 0.042, 0.165)))
                    _ = renderable(pivotN, res.sphere.mesh, res.outlineMat, M.compose(position: SIMD3(0, 0, side * 0.125), scale: SIMD3(0.105 * 1.15, 0.042 * 1.22, 0.165 * 1.13)))
                    wings.append(Wing(pivot: pivotN, pos: pos, side: side, flapZ: false, baseAngle: -side * 0.18))
                }
            }
        }

        if wantWheels {
            if limbGroup < 0 { limbGroup = group(rig) }
            let wheelR: Float = 0.14
            func wheelNode(_ p: SIMD3<Float>, faceAlongX: Bool) -> Int32 {
                let g = group(limbGroup, M.translation(p))
                _ = renderable(g, res.wheel, res.wheelMat, M.compose(position: .zero, rotation: SIMD3(0, faceAlongX ? .pi / 2 : 0, 0), scale: SIMD3(repeating: wheelR)))
                return g
            }
            if data.facing == "front" {
                let wx = max(0.28, a.bottom.width * 0.48)
                let wz = max(0.08, a.bottom.z * 0.45)
                for sx: Float in [-1, 1] {
                    let p = SIMD3(a.bottom.centerX + sx * wx, wheelR, wz * 0.2)
                    wheels.append(Wheel(group: wheelNode(p, faceAlongX: true), pos: p, spinZ: false, spinDir: 1))
                }
            } else {
                let spanX = max(0.22, min(0.48, a.bottom.width * 0.34))
                let wz = max(0.13, a.bottom.z * 0.92 + 0.025)
                let spinDir: Float = data.facing == "right" ? -1 : 1
                for sx: Float in [-1, 1] {
                    for sz: Float in [-1, 1] {
                        let p = SIMD3(a.bottom.centerX + sx * spanX, wheelR, sz * wz)
                        wheels.append(Wheel(group: wheelNode(p, faceAlongX: false), pos: p, spinZ: true, spinDir: spinDir))
                    }
                }
            }
        }

        let isFlyer = data.behavior == "flyer"
        shadow = r.createNode(withParent: root)
        r.attachRenderable(toNode: shadow, mesh: res.shadowPlane, material: isFlyer ? res.flyerShadowMat : res.shadowMat,
                           castShadows: false, receiveShadows: false, culling: true, priority: 4,
                           boxCenter: .zero, boxHalfExtent: SIMD3(0.65, 0.15, 0.65))
        shadowBaseScale = SIMD2(max(0.7, a.width * 1.15) * data.size, max(0.65, max(a.maxZ * 3.8, a.width * 0.75)) * data.size)
        r.setNode(shadow, localTransform: M.compose(position: SIMD3(0, 0.028, 0), scale: SIMD3(shadowBaseScale.x, 1, shadowBaseScale.y)))
    }

    /// applyCartoonLod()
    func applyLod(distSq: Float, lod: CreatureTierConfig) {
        let showOutline = distSq < lod.outlineDistSq
        if showOutline != outlineVisible { outlineVisible = showOutline; r.setNode(outlineMesh, visible: showOutline) }
        let showFace = distSq < lod.faceDistSq
        if showFace != faceVisible { faceVisible = showFace; if faceGroup >= 0 { r.setNode(faceGroup, visible: showFace) } }
        let showLimb = distSq < lod.limbDistSq
        if showLimb != limbVisible {
            limbVisible = showLimb
            if limbGroup >= 0 { r.setNode(limbGroup, visible: showLimb) }
            if wingGroup >= 0 { r.setNode(wingGroup, visible: showLimb) }
        }
        let cast = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq
        if cast != castShadowOn { castShadowOn = cast; r.setNode(bodyMesh, castShadows: cast) }
    }

    /// animateCartoonRig(). `rigWorld` is the rig node's world matrix.
    func animate(dt: Float, t: Float, now: Double, phase: Float, moving: Float, hopping: Bool, hopFrac: Float,
                 player: SIMD3<Float>, distToPlayerSq: Float, size: Float, wheelSpeed: Float, rigWorld: float4x4) {
        if faceVisible && !eyes.isEmpty {
            if blinkT > 0 {
                blinkT = max(0, blinkT - dt * 6.5)
                if blinkT == 0 && doubleBlink { doubleBlink = false; blinkT = 1 }
            } else if now >= nextBlinkAt {
                blinkT = 1
                doubleBlink = Float.random(in: 0..<1) < 0.22
                nextBlinkAt = now + 2.4 + Double.random(in: 0..<3.8)
            }
            let blinkClose = blinkT > 0 ? sin(blinkT * .pi) : 0
            let eyeScaleY = 1 - blinkClose * 0.92
            var local: SIMD3<Float>?
            if distToPlayerSq < 121 {
                local = M.transformPoint(rigWorld.inverse, SIMD3(player.x, player.y + 1.15, player.z))
            }
            let lerpK = min(1, dt * 8)
            let idleX = sin(t * 0.7 + phase) * 0.08
            let idleY = sin(t * 0.45 + phase * 1.7) * 0.05
            for i in eyes.indices {
                var e = eyes[i]
                r.setNode(e.group, localTransform: M.compose(position: e.pos, rotation: SIMD3(0, e.rotY, 0),
                                                              scale: SIMD3(e.radius, e.radius * eyeScaleY, e.radius)))
                var tx = idleX, ty = idleY
                if let lp = local {
                    var to = lp - e.anchor
                    let len = simd_length(to)
                    if len > 1e-3 {
                        to /= len
                        if simd_dot(to, e.outward) > -0.25 {
                            tx = max(-0.26, min(0.26, simd_dot(to, e.right) * 0.34))
                            ty = max(-0.22, min(0.22, to.y * 0.28))
                        }
                    }
                }
                e.pupilXY.x += (tx - e.pupilXY.x) * lerpK
                e.pupilXY.y += (ty - e.pupilXY.y) * lerpK
                r.setNode(e.pupil, localTransform: M.compose(position: SIMD3(e.pupilXY.x, e.pupilXY.y, 0),
                                                              rotation: SIMD3(-e.pupilXY.y * 0.45, e.pupilXY.x * 0.45, 0)))
                eyes[i] = e
            }
        }
        guard limbVisible else { return }
        if !feet.isEmpty {
            let walkCycle = t * 9.5 + phase
            for f in feet {
                var p = f.base
                var rot = SIMD3<Float>(0, 0, 0)
                if hopping {
                    let air = sin(hopFrac * .pi)
                    p.y = f.base.y - air * 0.025
                    if f.strideZ { rot.x = air * 0.35 } else { rot.z = -air * 0.35 }
                } else if moving > 0.01 {
                    let s = sin(walkCycle + f.phaseOffset)
                    let lift = max(0, cos(walkCycle + f.phaseOffset)) * 0.055 * moving
                    let stride = s * 0.085 * moving * f.strideSign
                    p.y += lift
                    if f.strideZ { p.z += stride; rot.x = -s * 0.32 * moving * f.strideSign } else { p.x += stride; rot.z = s * 0.32 * moving * f.strideSign }
                }
                r.setNode(f.group, localTransform: M.compose(position: p, rotation: rot))
            }
        }
        if !wings.isEmpty {
            let flap = sin(t * 15.5 + phase) * 0.68
            for w in wings {
                let a = w.baseAngle + w.side * flap
                r.setNode(w.pivot, localTransform: M.compose(position: w.pos, rotation: w.flapZ ? SIMD3(0, 0, a) : SIMD3(a, 0, 0)))
            }
        }
        if !wheels.isEmpty && wheelSpeed > 0 {
            let wheelR = 0.14 * max(0.5, size)
            let dA = wheelSpeed * dt / wheelR
            for i in wheels.indices {
                wheels[i].angle += dA * wheels[i].spinDir
                let w = wheels[i]
                r.setNode(w.group, localTransform: M.compose(position: w.pos, rotation: w.spinZ ? SIMD3(0, 0, w.angle) : SIMD3(w.angle, 0, 0)))
            }
        }
    }
}
