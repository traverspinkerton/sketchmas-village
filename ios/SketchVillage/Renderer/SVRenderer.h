// Thin Objective-C++ facade over Google Filament (v1.81.1, Metal backend).
//
// It is a port of `Bridge` in src/filament/bridge.ts minus the three.js
// mirroring: Swift owns the scene logic and talks to Filament through integer
// handles for meshes, textures, material instances and nodes (entities with a
// transform, optionally a renderable). The post chain (bloom bright pass,
// 2-level blur, sv_post_final, FXAA) and the render-target wiring follow
// Bridge.resize() / Bridge.render() exactly.

#import <Foundation/Foundation.h>
#import <QuartzCore/CAMetalLayer.h>
#import <simd/simd.h>

NS_ASSUME_NONNULL_BEGIN

/// Values pushed to sv_post_final / sv_post_bloom / sv_post_fxaa every frame
/// (same derivation as Bridge.render()).
typedef struct {
    float bloomStrength;      // 0 when bloom is off
    BOOL  bloomOn;            // run the 5 bloom passes
    float bloomThreshold;
    float exposure;
    float cameraNear;
    float cameraFar;
    float depthMode;
    float debug;
    float inkStrength;
    float inkThickness;
    float inkDetailStrength;
    simd_float3 inkColor;
    float tiltStrength;
    float focusY;
    float focusBand;
    float vignette;
    float paperGrain;
    float saturation;
    float warmth;
    float shadowLift;
    simd_float3 shadowTint;
    float fxaaEnabled;
} SVPostParams;

typedef NS_ENUM(NSInteger, SVCulling) {
    SVCullingNone = 0,
    SVCullingFront = 1,
    SVCullingBack = 2,
};

@interface SVRenderer : NSObject

/// Creates the Filament engine (Metal), loads every compiled material from
/// `materialsDirectory` (*.filamat) and sets up sun, IBL and post chain.
- (nullable instancetype)initWithLayer:(CAMetalLayer *)layer
                    materialsDirectory:(NSString *)materialsDirectory
                                 error:(NSError * _Nullable * _Nullable)error;

/// Pixel size of the drawable; recreates the render targets (Bridge.resize).
- (void)resizeWithPixelWidth:(int)width pixelHeight:(int)height dpr:(float)dpr;

// ---- Textures --------------------------------------------------------------
/// RGBA8 (non-premultiplied) pixels, top row first. Full mip chain built on the GPU.
- (int32_t)createTextureWithRGBA:(const uint8_t *)pixels width:(int)width height:(int)height srgb:(BOOL)srgb;
- (void)destroyTexture:(int32_t)texture;

// ---- Meshes ----------------------------------------------------------------
/// All per-vertex arrays have `vertexCount` entries (positions/normals float3,
/// colors/custom* float4, uvs float2). `normals` may be NULL (identity tangent
/// frames are uploaded, as the web bridge does for unlit primitives).
- (int32_t)createMeshWithVertexCount:(int)vertexCount
                           positions:(const float *)positions
                             normals:(const float * _Nullable)normals
                              colors:(const float *)colors
                                 uvs:(const float *)uvs
                             custom0:(const float *)custom0
                             custom1:(const float *)custom1
                             custom2:(const float *)custom2
                             indices:(const uint32_t *)indices
                          indexCount:(int)indexCount
                                 lit:(BOOL)lit;
/// Re-uploads the position stream (sparkle bursts).
- (void)updateMesh:(int32_t)mesh positions:(const float *)positions vertexCount:(int)vertexCount;
/// Re-uploads positions (float3), tangent quaternions (short4 normalized) and
/// outline normals (float4, custom2) for live-skinned puppet meshes (syncLive in bridge.ts).
- (void)updateMesh:(int32_t)mesh
         positions:(const float *)positions
             quats:(const int16_t *)quats
           custom2:(const float *)custom2
       vertexCount:(int)vertexCount;
- (void)destroyMesh:(int32_t)mesh;

// ---- Material instances -----------------------------------------------------
/// `name` is one of sv_clay, sv_unlit_opaque|transparent|add,
/// sv_billboard_transparent|add, sv_sky, sv_pond. Returns -1 if unknown.
- (int32_t)createMaterialInstance:(NSString *)name;
- (void)destroyMaterialInstance:(int32_t)mi;
- (void)material:(int32_t)mi setFloat:(float)value forName:(NSString *)name;
- (void)material:(int32_t)mi setFloat2:(simd_float2)value forName:(NSString *)name;
- (void)material:(int32_t)mi setFloat3:(simd_float3)value forName:(NSString *)name;
- (void)material:(int32_t)mi setFloat4:(simd_float4)value forName:(NSString *)name;
/// `texture` -1 binds the 1x1 white texture. Sampler: linear-mipmap-linear, repeat.
- (void)material:(int32_t)mi setTexture:(int32_t)texture forName:(NSString *)name;
- (void)material:(int32_t)mi setCulling:(SVCulling)culling;
- (void)material:(int32_t)mi setDepthWrite:(BOOL)enabled;
- (void)material:(int32_t)mi setDepthCulling:(BOOL)enabled;
- (void)material:(int32_t)mi setPolygonOffsetFactor:(float)factor units:(float)units;

// ---- Nodes -----------------------------------------------------------------
/// A node is an entity with a transform; `parent` -1 means the scene root.
- (int32_t)createNodeWithParent:(int32_t)parent;
- (void)setNode:(int32_t)node localTransform:(simd_float4x4)matrix;
- (void)attachRenderableToNode:(int32_t)node
                          mesh:(int32_t)mesh
                      material:(int32_t)mi
                   castShadows:(BOOL)castShadows
                receiveShadows:(BOOL)receiveShadows
                       culling:(BOOL)culling
                      priority:(int)priority
                     boxCenter:(simd_float3)center
                 boxHalfExtent:(simd_float3)halfExtent;
/// Hides/shows the node and its whole subtree.
- (void)setNode:(int32_t)node visible:(BOOL)visible;
- (void)setNode:(int32_t)node castShadows:(BOOL)castShadows;
/// Draws only the first `indexCount` indices (particle ratio per quality tier).
- (void)setNode:(int32_t)node indexCount:(int)indexCount;
/// Destroys the node and its subtree (meshes/materials are not destroyed).
- (void)destroyNode:(int32_t)node;

// ---- Frame -----------------------------------------------------------------
/// `projection` is an OpenGL-style projection (three.js PerspectiveCamera);
/// `cameraWorld` is the camera's model (world) matrix.
- (void)setCameraProjection:(simd_float4x4)projection near:(double)near far:(double)far cameraWorld:(simd_float4x4)cameraWorld;
- (void)setSunDirection:(simd_float3)direction;
- (void)setShadowsEnabled:(BOOL)enabled;
- (void)setMaterialGlobals:(simd_float4)g0 g1:(simd_float4)g1 g2:(simd_float4)g2 g3:(simd_float4)g3;
- (void)setPostParams:(SVPostParams)params;
/// Returns YES if a frame was submitted.
- (BOOL)renderFrame;
/// Capture the graded scene on the next successful frame, without UI overlays.
- (void)capturePostcard:(void (^)(NSData * _Nullable, NSInteger, NSInteger))completion
    NS_SWIFT_NAME(capturePostcard(_:));

@property (nonatomic, readonly) int renderableCount;

@end

NS_ASSUME_NONNULL_END
