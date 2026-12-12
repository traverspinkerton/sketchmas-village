#import "SVRenderer.h"

#include <filament/Camera.h>
#include <filament/Engine.h>
#include <filament/IndexBuffer.h>
#include <filament/IndirectLight.h>
#include <filament/LightManager.h>
#include <filament/Material.h>
#include <filament/MaterialInstance.h>
#include <filament/RenderTarget.h>
#include <filament/RenderableManager.h>
#include <filament/Renderer.h>
#include <filament/Scene.h>
#include <filament/SwapChain.h>
#include <filament/Texture.h>
#include <filament/TextureSampler.h>
#include <filament/TransformManager.h>
#include <filament/VertexBuffer.h>
#include <filament/View.h>
#include <filament/Viewport.h>
#include <geometry/SurfaceOrientation.h>
#include <utils/EntityManager.h>

#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>

using namespace filament;
using namespace filament::math;
using utils::Entity;
using utils::EntityManager;

namespace {

// Same stream layout as LAYOUT in src/filament/bridge.ts.
enum Slot : uint8_t { POS = 0, TAN = 1, COL = 2, UV = 3, C0 = 4, C1 = 5, C2 = 6 };

struct Mesh {
    VertexBuffer* vb = nullptr;
    IndexBuffer* ib = nullptr;
    int vertexCount = 0;
    int indexCount = 0;
};

struct Node {
    Entity entity;
    int32_t parent = -1;
    std::vector<int32_t> children;
    bool visible = true;       // own flag
    bool renderable = false;
    bool inScene = false;
    int32_t mesh = -1;
};

struct Target {
    RenderTarget* rt = nullptr;
    Texture* color = nullptr;
    Texture* depth = nullptr;
    int w = 1, h = 1;
};

struct PostPass {
    View* view = nullptr;
    Scene* scene = nullptr;
    Entity entity;
    MaterialInstance* mi = nullptr;
};

void freeBuffer(void* buffer, size_t, void*) { free(buffer); }

template <typename T>
void* copyOf(const T* src, size_t count) {
    void* p = malloc(sizeof(T) * count);
    memcpy(p, src, sizeof(T) * count);
    return p;
}

mat4 toMat4(simd_float4x4 m) {
    mat4 r;
    for (int c = 0; c < 4; c++)
        for (int k = 0; k < 4; k++) r[c][k] = m.columns[c][k];
    return r;
}

mat4f toMat4f(simd_float4x4 m) {
    mat4f r;
    for (int c = 0; c < 4; c++)
        for (int k = 0; k < 4; k++) r[c][k] = m.columns[c][k];
    return r;
}

} // namespace

@implementation SVRenderer {
    void (^_postcard)(NSData *, NSInteger, NSInteger);
    Engine* _engine;
    SwapChain* _swapChain;
    Renderer* _renderer;
    Scene* _scene;
    View* _view;
    Entity _cameraEntity;
    Camera* _camera;
    Entity _sun;
    IndirectLight* _ibl;
    std::unordered_map<std::string, Material*> _materials;
    Texture* _white;
    TextureSampler _linearSampler;

    std::unordered_map<int32_t, Mesh> _meshes;
    std::unordered_map<int32_t, Texture*> _textures;
    std::unordered_map<int32_t, MaterialInstance*> _instances;
    std::unordered_map<int32_t, Node> _nodes;
    int32_t _nextId;

    // Post chain
    bool _postReady;
    // Fresh Metal render targets hold garbage (WebGL zero-fills them), so the
    // bloom chain runs once after every resize even when bloom is off; the
    // final pass then multiplies finite values by bloomStrength 0.
    int _bloomPrimeFrames;
    PostPass _bright, _blurH1, _blurV1, _blurH2, _blurV2, _final, _fxaa;
    std::unordered_map<std::string, Target> _targets;
    Entity _postCameraEntity;
    Camera* _postCamera;
    VertexBuffer* _fsVb;
    IndexBuffer* _fsIb;
    SVPostParams _post;
    int _width, _height;
    int _renderables;
}

- (nullable instancetype)initWithLayer:(CAMetalLayer *)layer
                    materialsDirectory:(NSString *)materialsDirectory
                                 error:(NSError **)error {
    if (!(self = [super init])) return nil;
    _nextId = 1;
    _width = _height = 1;
    _engine = Engine::create(Engine::Backend::METAL);
    if (!_engine) {
        if (error) *error = [NSError errorWithDomain:@"SVRenderer" code:1 userInfo:@{NSLocalizedDescriptionKey: @"Filament could not start Metal."}];
        return nil;
    }
    _swapChain = _engine->createSwapChain((__bridge void*)layer);
    _renderer = _engine->createRenderer();
    _scene = _engine->createScene();
    _view = _engine->createView();
    _cameraEntity = EntityManager::get().create();
    _camera = _engine->createCamera(_cameraEntity);
    _camera->setExposure(1.0f);
    _view->setCamera(_camera);
    _view->setScene(_scene);
    _view->setPostProcessingEnabled(false);
    _view->setShadowingEnabled(true);
    _view->setShadowType(View::ShadowType::PCF);
    Renderer::ClearOptions clear;
    clear.clearColor = {0, 0, 0, 1};
    clear.clear = true;
    _renderer->setClearOptions(clear);

    NSArray<NSString*>* names = @[@"sv_clay", @"sv_unlit_opaque", @"sv_unlit_transparent", @"sv_unlit_add",
                                  @"sv_billboard_transparent", @"sv_billboard_add", @"sv_sky", @"sv_pond",
                                  @"sv_post_bloom", @"sv_post_final", @"sv_post_fxaa"];
    for (NSString* name in names) {
        NSString* path = [[materialsDirectory stringByAppendingPathComponent:name] stringByAppendingPathExtension:@"filamat"];
        NSData* data = [NSData dataWithContentsOfFile:path];
        if (!data) {
            if (error) *error = [NSError errorWithDomain:@"SVRenderer" code:2 userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithFormat:@"Missing material %@", path]}];
            return nil;
        }
        Material* m = Material::Builder().package(data.bytes, data.length).build(*_engine);
        if (!m) {
            if (error) *error = [NSError errorWithDomain:@"SVRenderer" code:3 userInfo:@{NSLocalizedDescriptionKey: [NSString stringWithFormat:@"Material %@ failed to load (Filament version mismatch?)", name]}];
            return nil;
        }
        _materials[name.UTF8String] = m;
    }

    _linearSampler = TextureSampler(TextureSampler::MinFilter::LINEAR_MIPMAP_LINEAR, TextureSampler::MagFilter::LINEAR, TextureSampler::WrapMode::REPEAT);
    _white = Texture::Builder().width(1).height(1).levels(1).sampler(Texture::Sampler::SAMPLER_2D)
                 .format(Texture::InternalFormat::RGBA8).build(*_engine);
    uint8_t* px = (uint8_t*)malloc(4);
    px[0] = px[1] = px[2] = px[3] = 255;
    _white->setImage(*_engine, 0, Texture::PixelBufferDescriptor(px, 4, Texture::Format::RGBA, Texture::Type::UBYTE, freeBuffer));

    // Sun: shadow visibility only (colour/intensity are applied in the materials).
    _sun = EntityManager::get().create();
    LightManager::ShadowOptions so;
    so.mapSize = 2048;
    so.shadowCascades = 2;
    so.shadowFar = 70.0f;
    so.stable = true;
    so.constantBias = 0.002f;
    so.normalBias = 1.0f;
    so.polygonOffsetConstant = 0.5f;
    so.polygonOffsetSlope = 2.0f;
    LightManager::Builder(LightManager::Type::DIRECTIONAL)
        .color({1, 1, 1})
        .intensity(1.0f)
        .direction({0, -1, 0})
        .castShadows(true)
        .shadowOptions(so)
        .build(*_engine, _sun);
    _scene->addEntity(_sun);
    float3 sh[1] = {float3(0)};
    _ibl = IndirectLight::Builder().irradiance(1, sh).intensity(0.0f).build(*_engine);
    _scene->setIndirectLight(_ibl);

    // Post chain: full-screen triangle with an ortho camera, as in the bridge.
    _postCameraEntity = EntityManager::get().create();
    _postCamera = _engine->createCamera(_postCameraEntity);
    _postCamera->setProjection(Camera::Projection::ORTHO, -1, 1, -1, 1, 0, 1);
    static const float fsPos[] = {-1, -1, 0.5f, 3, -1, 0.5f, -1, 3, 0.5f};
    static const float fsUv[] = {0, 0, 2, 0, 0, 2};
    static const uint16_t fsIdx[] = {0, 1, 2};
    _fsVb = VertexBuffer::Builder().vertexCount(3).bufferCount(2)
                .attribute(VertexAttribute::POSITION, 0, VertexBuffer::AttributeType::FLOAT3, 0, 12)
                .attribute(VertexAttribute::UV0, 1, VertexBuffer::AttributeType::FLOAT2, 0, 8)
                .build(*_engine);
    _fsVb->setBufferAt(*_engine, 0, VertexBuffer::BufferDescriptor(copyOf(fsPos, 9), sizeof(fsPos), freeBuffer));
    _fsVb->setBufferAt(*_engine, 1, VertexBuffer::BufferDescriptor(copyOf(fsUv, 6), sizeof(fsUv), freeBuffer));
    _fsIb = IndexBuffer::Builder().indexCount(3).bufferType(IndexBuffer::IndexType::USHORT).build(*_engine);
    _fsIb->setBuffer(*_engine, IndexBuffer::BufferDescriptor(copyOf(fsIdx, 3), sizeof(fsIdx), freeBuffer));

    _bright = [self makePass:"sv_post_bloom"];
    _blurH1 = [self makePass:"sv_post_bloom"];
    _blurV1 = [self makePass:"sv_post_bloom"];
    _blurH2 = [self makePass:"sv_post_bloom"];
    _blurV2 = [self makePass:"sv_post_bloom"];
    _final = [self makePass:"sv_post_final"];
    _fxaa = [self makePass:"sv_post_fxaa"];
    _postReady = false;
    memset(&_post, 0, sizeof(_post));
    return self;
}

- (void)dealloc {
    if (!_engine) return;
    for (auto& kv : _nodes) {
        if (kv.second.renderable) _engine->getRenderableManager().destroy(kv.second.entity);
        _engine->getTransformManager().destroy(kv.second.entity);
        _engine->destroy(kv.second.entity);
    }
    for (auto& kv : _instances) _engine->destroy(kv.second);
    for (auto& kv : _meshes) {
        _engine->destroy(kv.second.vb);
        _engine->destroy(kv.second.ib);
    }
    for (auto& kv : _textures) _engine->destroy(kv.second);
    [self destroyTargets];
    for (PostPass* p : {&_bright, &_blurH1, &_blurV1, &_blurH2, &_blurV2, &_final, &_fxaa}) {
        _engine->destroy(p->entity);
        _engine->destroy(p->mi);
        _engine->destroy(p->scene);
        _engine->destroy(p->view);
    }
    _engine->destroy(_fsVb);
    _engine->destroy(_fsIb);
    _engine->destroy(_white);
    _engine->destroy(_ibl);
    _engine->destroy(_sun);
    for (auto& kv : _materials) _engine->destroy(kv.second);
    _engine->destroyCameraComponent(_cameraEntity);
    _engine->destroyCameraComponent(_postCameraEntity);
    _engine->destroy(_view);
    _engine->destroy(_scene);
    _engine->destroy(_renderer);
    _engine->destroy(_swapChain);
    Engine::destroy(&_engine);
}

// ---------------------------------------------------------------------------
// Post chain

- (PostPass)makePass:(const char*)material {
    PostPass p;
    p.view = _engine->createView();
    p.scene = _engine->createScene();
    p.entity = EntityManager::get().create();
    p.mi = _materials[material]->createInstance();
    RenderableManager::Builder(1)
        .boundingBox({{0, 0, 0}, {10, 10, 10}})
        .material(0, p.mi)
        .geometry(0, RenderableManager::PrimitiveType::TRIANGLES, _fsVb, _fsIb)
        .culling(false)
        .castShadows(false)
        .receiveShadows(false)
        .build(*_engine, p.entity);
    p.scene->addEntity(p.entity);
    p.view->setScene(p.scene);
    p.view->setCamera(_postCamera);
    p.view->setPostProcessingEnabled(false);
    p.view->setShadowingEnabled(false);
    return p;
}

- (void)makeTarget:(const std::string&)name w:(int)w h:(int)h hdr:(bool)hdr depth:(bool)withDepth {
    Target t;
    t.w = w;
    t.h = h;
    auto usage = Texture::Usage::COLOR_ATTACHMENT | Texture::Usage::SAMPLEABLE;
    if (name == "ldr") usage |= Texture::Usage::BLIT_SRC;
    t.color = Texture::Builder().width(w).height(h).levels(1).sampler(Texture::Sampler::SAMPLER_2D)
                  .format(hdr ? Texture::InternalFormat::RGBA16F : Texture::InternalFormat::RGBA8)
                  .usage(usage)
                  .build(*_engine);
    auto b = RenderTarget::Builder().texture(RenderTarget::AttachmentPoint::COLOR, t.color);
    if (withDepth) {
        t.depth = Texture::Builder().width(w).height(h).levels(1).sampler(Texture::Sampler::SAMPLER_2D)
                      .format(Texture::InternalFormat::DEPTH32F)
                      .usage(Texture::Usage::DEPTH_ATTACHMENT | Texture::Usage::SAMPLEABLE)
                      .build(*_engine);
        b.texture(RenderTarget::AttachmentPoint::DEPTH, t.depth);
    }
    t.rt = b.build(*_engine);
    _targets[name] = t;
}

- (void)destroyTargets {
    for (auto& kv : _targets) {
        _engine->destroy(kv.second.rt);
        _engine->destroy(kv.second.color);
        if (kv.second.depth) _engine->destroy(kv.second.depth);
    }
    _targets.clear();
}

- (void)resizeWithPixelWidth:(int)pw pixelHeight:(int)ph dpr:(float)dpr {
    pw = std::max(1, pw);
    ph = std::max(1, ph);
    if (_postReady && pw == _width && ph == _height) return;
    // Targets may still be referenced by in-flight frames; flush first.
    _engine->flushAndWait();
    _width = pw;
    _height = ph;
    [self destroyTargets];
    auto half = [](int n, int d) { return std::max(1, (int)std::lround((double)n / d)); };
    [self makeTarget:"scene" w:pw h:ph hdr:true depth:true];
    [self makeTarget:"bright" w:half(pw, 2) h:half(ph, 2) hdr:true depth:false];
    [self makeTarget:"q1" w:half(pw, 4) h:half(ph, 4) hdr:true depth:false];
    [self makeTarget:"q2" w:half(pw, 4) h:half(ph, 4) hdr:true depth:false];
    [self makeTarget:"e1" w:half(pw, 8) h:half(ph, 8) hdr:true depth:false];
    [self makeTarget:"e2" w:half(pw, 8) h:half(ph, 8) hdr:true depth:false];
    [self makeTarget:"ldr" w:pw h:ph hdr:false depth:false];

    TextureSampler lin(TextureSampler::MinFilter::LINEAR, TextureSampler::MagFilter::LINEAR, TextureSampler::WrapMode::CLAMP_TO_EDGE);
    TextureSampler nearest(TextureSampler::MinFilter::NEAREST, TextureSampler::MagFilter::NEAREST, TextureSampler::WrapMode::CLAMP_TO_EDGE);
    auto& r = _targets;
    auto bind = [&](PostPass& pass, const char* target) {
        if (target) {
            Target& t = r[target];
            pass.view->setRenderTarget(t.rt);
            pass.view->setViewport({0, 0, (uint32_t)t.w, (uint32_t)t.h});
        } else {
            pass.view->setRenderTarget(nullptr);
            pass.view->setViewport({0, 0, (uint32_t)pw, (uint32_t)ph});
        }
    };
    _view->setRenderTarget(r["scene"].rt);
    _view->setViewport({0, 0, (uint32_t)pw, (uint32_t)ph});

    bind(_bright, "bright");
    _bright.mi->setParameter("source", r["scene"].color, lin);
    bind(_blurH1, "q1");
    _blurH1.mi->setParameter("source", r["bright"].color, lin);
    bind(_blurV1, "q2");
    _blurV1.mi->setParameter("source", r["q1"].color, lin);
    bind(_blurH2, "e1");
    _blurH2.mi->setParameter("source", r["q2"].color, lin);
    bind(_blurV2, "e2");
    _blurV2.mi->setParameter("source", r["e1"].color, lin);
    auto setBlur = [](PostPass& p, float2 dir) {
        p.mi->setParameter("mode", 1.0f);
        p.mi->setParameter("direction", dir);
    };
    _bright.mi->setParameter("mode", 0.0f);
    setBlur(_blurH1, {1.0f / r["bright"].w, 0});
    setBlur(_blurV1, {0, 1.0f / r["q1"].h});
    setBlur(_blurH2, {1.0f / r["q2"].w, 0});
    setBlur(_blurV2, {0, 1.0f / r["e1"].h});

    bind(_final, "ldr");
    _final.mi->setParameter("sceneColor", r["scene"].color, lin);
    _final.mi->setParameter("sceneDepth", r["scene"].depth, nearest);
    _final.mi->setParameter("bloomA", r["q2"].color, lin);
    _final.mi->setParameter("bloomB", r["e2"].color, lin);
    _final.mi->setParameter("resolution", float2(pw, ph));
    _final.mi->setParameter("dpr", dpr);
    bind(_fxaa, nullptr);
    _fxaa.mi->setParameter("source", r["ldr"].color, lin);
    _fxaa.mi->setParameter("texelSize", float2(1.0f / pw, 1.0f / ph));
    _postReady = true;
    _bloomPrimeFrames = 2;
}

// ---------------------------------------------------------------------------
// Textures

- (int32_t)createTextureWithRGBA:(const uint8_t *)pixels width:(int)w height:(int)h srgb:(BOOL)srgb {
    int levels = (int)std::floor(std::log2((double)std::max(w, h))) + 1;
    Texture* t = Texture::Builder().width(w).height(h).levels(levels).sampler(Texture::Sampler::SAMPLER_2D)
                     .format(srgb ? Texture::InternalFormat::SRGB8_A8 : Texture::InternalFormat::RGBA8)
                     .usage(Texture::Usage::DEFAULT | Texture::Usage::GEN_MIPMAPPABLE)
                     .build(*_engine);
    size_t bytes = (size_t)w * h * 4;
    t->setImage(*_engine, 0, Texture::PixelBufferDescriptor(copyOf(pixels, bytes), bytes, Texture::Format::RGBA, Texture::Type::UBYTE, freeBuffer));
    if (levels > 1) t->generateMipmaps(*_engine);
    int32_t id = _nextId++;
    _textures[id] = t;
    return id;
}

- (void)destroyTexture:(int32_t)texture {
    auto it = _textures.find(texture);
    if (it == _textures.end()) return;
    _engine->destroy(it->second);
    _textures.erase(it);
}

// ---------------------------------------------------------------------------
// Meshes

- (int32_t)createMeshWithVertexCount:(int)n
                           positions:(const float *)positions
                             normals:(const float *)normals
                              colors:(const float *)colors
                                 uvs:(const float *)uvs
                             custom0:(const float *)custom0
                             custom1:(const float *)custom1
                             custom2:(const float *)custom2
                             indices:(const uint32_t *)indices
                          indexCount:(int)indexCount
                                 lit:(BOOL)lit {
    if (n <= 0 || indexCount <= 0) return -1;
    using AT = VertexBuffer::AttributeType;
    VertexBuffer* vb = VertexBuffer::Builder()
        .vertexCount(n)
        .bufferCount(7)
        .attribute(VertexAttribute::POSITION, POS, AT::FLOAT3, 0, 12)
        .attribute(VertexAttribute::TANGENTS, TAN, AT::SHORT4, 0, 8)
        .normalized(VertexAttribute::TANGENTS)
        .attribute(VertexAttribute::COLOR, COL, AT::FLOAT4, 0, 16)
        .attribute(VertexAttribute::UV0, UV, AT::FLOAT2, 0, 8)
        .attribute(VertexAttribute::CUSTOM0, C0, AT::FLOAT4, 0, 16)
        .attribute(VertexAttribute::CUSTOM1, C1, AT::FLOAT4, 0, 16)
        .attribute(VertexAttribute::CUSTOM2, C2, AT::FLOAT4, 0, 16)
        .build(*_engine);
    short4* quats = (short4*)malloc(sizeof(short4) * n);
    if (lit && normals) {
        auto* so = geometry::SurfaceOrientation::Builder()
                       .vertexCount(n)
                       .normals((const float3*)normals)
                       .build();
        so->getQuats(quats, n);
        delete so;
    } else {
        for (int i = 0; i < n; i++) quats[i] = short4(0, 0, 0, 32767);
    }
    vb->setBufferAt(*_engine, POS, VertexBuffer::BufferDescriptor(copyOf(positions, n * 3), n * 12, freeBuffer));
    vb->setBufferAt(*_engine, TAN, VertexBuffer::BufferDescriptor(quats, n * 8, freeBuffer));
    vb->setBufferAt(*_engine, COL, VertexBuffer::BufferDescriptor(copyOf(colors, n * 4), n * 16, freeBuffer));
    vb->setBufferAt(*_engine, UV, VertexBuffer::BufferDescriptor(copyOf(uvs, n * 2), n * 8, freeBuffer));
    vb->setBufferAt(*_engine, C0, VertexBuffer::BufferDescriptor(copyOf(custom0, n * 4), n * 16, freeBuffer));
    vb->setBufferAt(*_engine, C1, VertexBuffer::BufferDescriptor(copyOf(custom1, n * 4), n * 16, freeBuffer));
    vb->setBufferAt(*_engine, C2, VertexBuffer::BufferDescriptor(copyOf(custom2, n * 4), n * 16, freeBuffer));
    IndexBuffer* ib = IndexBuffer::Builder().indexCount(indexCount).bufferType(IndexBuffer::IndexType::UINT).build(*_engine);
    ib->setBuffer(*_engine, IndexBuffer::BufferDescriptor(copyOf(indices, indexCount), indexCount * 4, freeBuffer));
    int32_t id = _nextId++;
    _meshes[id] = Mesh{vb, ib, n, indexCount};
    return id;
}

- (void)updateMesh:(int32_t)mesh positions:(const float *)positions vertexCount:(int)vertexCount {
    auto it = _meshes.find(mesh);
    if (it == _meshes.end() || vertexCount != it->second.vertexCount) return;
    it->second.vb->setBufferAt(*_engine, POS, VertexBuffer::BufferDescriptor(copyOf(positions, vertexCount * 3), vertexCount * 12, freeBuffer));
}

- (void)updateMesh:(int32_t)mesh
         positions:(const float *)positions
             quats:(const int16_t *)quats
           custom2:(const float *)custom2
       vertexCount:(int)vertexCount {
    auto it = _meshes.find(mesh);
    if (it == _meshes.end() || vertexCount != it->second.vertexCount) return;
    VertexBuffer* vb = it->second.vb;
    vb->setBufferAt(*_engine, POS, VertexBuffer::BufferDescriptor(copyOf(positions, (size_t)vertexCount * 3), (size_t)vertexCount * 12, freeBuffer));
    vb->setBufferAt(*_engine, TAN, VertexBuffer::BufferDescriptor(copyOf(quats, (size_t)vertexCount * 4), (size_t)vertexCount * 8, freeBuffer));
    vb->setBufferAt(*_engine, C2, VertexBuffer::BufferDescriptor(copyOf(custom2, (size_t)vertexCount * 4), (size_t)vertexCount * 16, freeBuffer));
}

- (void)destroyMesh:(int32_t)mesh {
    auto it = _meshes.find(mesh);
    if (it == _meshes.end()) return;
    _engine->destroy(it->second.vb);
    _engine->destroy(it->second.ib);
    _meshes.erase(it);
}

// ---------------------------------------------------------------------------
// Material instances

- (int32_t)createMaterialInstance:(NSString *)name {
    auto it = _materials.find(name.UTF8String);
    if (it == _materials.end()) return -1;
    int32_t id = _nextId++;
    MaterialInstance* mi = it->second->createInstance();
    // Every sampler gets the white texture until the caller binds one (null texture == white).
    size_t count = it->second->getParameterCount();
    std::vector<Material::ParameterInfo> infos(count);
    it->second->getParameters(infos.data(), count);
    for (auto const& info : infos) {
        if (info.isSampler) mi->setParameter(info.name, _white, _linearSampler);
    }
    _instances[id] = mi;
    return id;
}

- (void)destroyMaterialInstance:(int32_t)mi {
    auto it = _instances.find(mi);
    if (it == _instances.end()) return;
    _engine->destroy(it->second);
    _instances.erase(it);
}

- (MaterialInstance*)mi:(int32_t)mi name:(NSString*)name {
    auto it = _instances.find(mi);
    if (it == _instances.end()) return nullptr;
    // Unknown parameter names would abort inside Filament; skip them instead.
    if (name && !it->second->getMaterial()->hasParameter(name.UTF8String)) return nullptr;
    return it->second;
}

- (void)material:(int32_t)mi setFloat:(float)value forName:(NSString *)name {
    if (auto* m = [self mi:mi name:name]) m->setParameter(name.UTF8String, value);
}
- (void)material:(int32_t)mi setFloat2:(simd_float2)v forName:(NSString *)name {
    if (auto* m = [self mi:mi name:name]) m->setParameter(name.UTF8String, float2(v.x, v.y));
}
- (void)material:(int32_t)mi setFloat3:(simd_float3)v forName:(NSString *)name {
    if (auto* m = [self mi:mi name:name]) m->setParameter(name.UTF8String, float3(v.x, v.y, v.z));
}
- (void)material:(int32_t)mi setFloat4:(simd_float4)v forName:(NSString *)name {
    if (auto* m = [self mi:mi name:name]) m->setParameter(name.UTF8String, float4(v.x, v.y, v.z, v.w));
}
- (void)material:(int32_t)mi setTexture:(int32_t)texture forName:(NSString *)name {
    auto* m = [self mi:mi name:name];
    if (!m) return;
    auto it = _textures.find(texture);
    Texture* t = it == _textures.end() ? _white : it->second;
    m->setParameter(name.UTF8String, t, _linearSampler);
}
- (void)material:(int32_t)mi setCulling:(SVCulling)culling {
    if (auto* m = [self mi:mi name:nil])
        m->setCullingMode(culling == SVCullingNone ? MaterialInstance::CullingMode::NONE
                          : culling == SVCullingFront ? MaterialInstance::CullingMode::FRONT
                                                      : MaterialInstance::CullingMode::BACK);
}
- (void)material:(int32_t)mi setDepthWrite:(BOOL)enabled {
    if (auto* m = [self mi:mi name:nil]) m->setDepthWrite(enabled);
}
- (void)material:(int32_t)mi setDepthCulling:(BOOL)enabled {
    if (auto* m = [self mi:mi name:nil]) m->setDepthCulling(enabled);
}
- (void)material:(int32_t)mi setPolygonOffsetFactor:(float)factor units:(float)units {
    if (auto* m = [self mi:mi name:nil]) m->setPolygonOffset(factor, units);
}

// ---------------------------------------------------------------------------
// Nodes

- (int32_t)createNodeWithParent:(int32_t)parent {
    Node node;
    node.entity = EntityManager::get().create();
    auto& tm = _engine->getTransformManager();
    auto pit = _nodes.find(parent);
    if (pit != _nodes.end()) {
        tm.create(node.entity, tm.getInstance(pit->second.entity));
        node.parent = parent;
    } else {
        tm.create(node.entity);
    }
    int32_t id = _nextId++;
    if (pit != _nodes.end()) pit->second.children.push_back(id);
    _nodes[id] = node;
    return id;
}

- (void)setNode:(int32_t)node localTransform:(simd_float4x4)matrix {
    auto it = _nodes.find(node);
    if (it == _nodes.end()) return;
    auto& tm = _engine->getTransformManager();
    tm.setTransform(tm.getInstance(it->second.entity), toMat4f(matrix));
}

- (bool)effectiveVisible:(int32_t)node {
    for (int32_t n = node; n >= 0;) {
        auto it = _nodes.find(n);
        if (it == _nodes.end()) break;
        if (!it->second.visible) return false;
        n = it->second.parent;
    }
    return true;
}

- (void)applyVisibility:(int32_t)node parentVisible:(bool)parentVisible {
    auto it = _nodes.find(node);
    if (it == _nodes.end()) return;
    bool vis = parentVisible && it->second.visible;
    if (it->second.renderable) {
        auto& rm = _engine->getRenderableManager();
        rm.setLayerMask(rm.getInstance(it->second.entity), 0xFF, vis ? 0x1 : 0x0);
    }
    std::vector<int32_t> kids = it->second.children;
    for (int32_t c : kids) [self applyVisibility:c parentVisible:vis];
}

- (void)attachRenderableToNode:(int32_t)node
                          mesh:(int32_t)mesh
                      material:(int32_t)mi
                   castShadows:(BOOL)castShadows
                receiveShadows:(BOOL)receiveShadows
                       culling:(BOOL)culling
                      priority:(int)priority
                     boxCenter:(simd_float3)center
                 boxHalfExtent:(simd_float3)halfExtent {
    auto nit = _nodes.find(node);
    auto mit = _meshes.find(mesh);
    auto iit = _instances.find(mi);
    if (nit == _nodes.end() || mit == _meshes.end() || iit == _instances.end() || nit->second.renderable) return;
    RenderableManager::Builder(1)
        .boundingBox({{center.x, center.y, center.z}, {halfExtent.x, halfExtent.y, halfExtent.z}})
        .material(0, iit->second)
        .geometry(0, RenderableManager::PrimitiveType::TRIANGLES, mit->second.vb, mit->second.ib, 0, mit->second.indexCount)
        .culling(culling)
        .castShadows(castShadows)
        .receiveShadows(receiveShadows)
        .priority((uint8_t)std::clamp(priority, 0, 7))
        .build(*_engine, nit->second.entity);
    nit->second.renderable = true;
    nit->second.mesh = mesh;
    _scene->addEntity(nit->second.entity);
    nit->second.inScene = true;
    _renderables++;
    if (![self effectiveVisible:node]) {
        auto& rm = _engine->getRenderableManager();
        rm.setLayerMask(rm.getInstance(nit->second.entity), 0xFF, 0x0);
    }
}

- (void)setNode:(int32_t)node visible:(BOOL)visible {
    auto it = _nodes.find(node);
    if (it == _nodes.end() || it->second.visible == (bool)visible) return;
    it->second.visible = visible;
    bool parentVisible = it->second.parent < 0 ? true : [self effectiveVisible:it->second.parent];
    [self applyVisibility:node parentVisible:parentVisible];
}

- (void)setNode:(int32_t)node castShadows:(BOOL)castShadows {
    auto it = _nodes.find(node);
    if (it == _nodes.end() || !it->second.renderable) return;
    auto& rm = _engine->getRenderableManager();
    rm.setCastShadows(rm.getInstance(it->second.entity), castShadows);
}

- (void)setNode:(int32_t)node indexCount:(int)indexCount {
    auto it = _nodes.find(node);
    if (it == _nodes.end() || !it->second.renderable) return;
    auto mit = _meshes.find(it->second.mesh);
    if (mit == _meshes.end()) return;
    auto& rm = _engine->getRenderableManager();
    int count = std::clamp(indexCount, 0, mit->second.indexCount);
    rm.setGeometryAt(rm.getInstance(it->second.entity), 0, RenderableManager::PrimitiveType::TRIANGLES,
                     mit->second.vb, mit->second.ib, 0, count);
}

- (void)destroyNode:(int32_t)node {
    auto it = _nodes.find(node);
    if (it == _nodes.end()) return;
    std::vector<int32_t> kids = it->second.children;
    for (int32_t c : kids) [self destroyNode:c];
    it = _nodes.find(node);
    Node n = it->second;
    if (n.parent >= 0) {
        auto pit = _nodes.find(n.parent);
        if (pit != _nodes.end()) {
            auto& ch = pit->second.children;
            ch.erase(std::remove(ch.begin(), ch.end(), node), ch.end());
        }
    }
    if (n.inScene) _scene->remove(n.entity);
    if (n.renderable) {
        _engine->getRenderableManager().destroy(n.entity);
        _renderables--;
    }
    _engine->getTransformManager().destroy(n.entity);
    _engine->destroy(n.entity);
    EntityManager::get().destroy(n.entity);
    _nodes.erase(node);
}

- (int)renderableCount {
    return _renderables;
}

// ---------------------------------------------------------------------------
// Frame

- (void)setCameraProjection:(simd_float4x4)projection near:(double)near far:(double)far cameraWorld:(simd_float4x4)cameraWorld {
    _camera->setCustomProjection(toMat4(projection), near, far);
    _camera->setModelMatrix(toMat4(cameraWorld));
}

- (void)setSunDirection:(simd_float3)d {
    auto& lm = _engine->getLightManager();
    lm.setDirection(lm.getInstance(_sun), {d.x, d.y, d.z});
}

- (void)setShadowsEnabled:(BOOL)enabled {
    auto& lm = _engine->getLightManager();
    lm.setShadowCaster(lm.getInstance(_sun), enabled);
}

- (void)setMaterialGlobals:(simd_float4)g0 g1:(simd_float4)g1 g2:(simd_float4)g2 g3:(simd_float4)g3 {
    _view->setMaterialGlobal(0, float4(g0.x, g0.y, g0.z, g0.w));
    _view->setMaterialGlobal(1, float4(g1.x, g1.y, g1.z, g1.w));
    _view->setMaterialGlobal(2, float4(g2.x, g2.y, g2.z, g2.w));
    _view->setMaterialGlobal(3, float4(g3.x, g3.y, g3.z, g3.w));
}

- (void)setPostParams:(SVPostParams)p {
    _post = p;
    MaterialInstance* fm = _final.mi;
    fm->setParameter("bloomStrength", p.bloomStrength);
    fm->setParameter("exposure", p.exposure);
    fm->setParameter("cameraNear", p.cameraNear);
    fm->setParameter("cameraFar", p.cameraFar);
    fm->setParameter("depthMode", p.depthMode);
    fm->setParameter("debug", p.debug);
    fm->setParameter("inkStrength", p.inkStrength);
    fm->setParameter("inkThickness", p.inkThickness);
    fm->setParameter("inkDetailStrength", p.inkDetailStrength);
    fm->setParameter("inkColor", float3(p.inkColor.x, p.inkColor.y, p.inkColor.z));
    fm->setParameter("tiltStrength", p.tiltStrength);
    fm->setParameter("focusY", p.focusY);
    fm->setParameter("focusBand", p.focusBand);
    fm->setParameter("vignette", p.vignette);
    fm->setParameter("paperGrain", p.paperGrain);
    fm->setParameter("saturation", p.saturation);
    fm->setParameter("warmth", p.warmth);
    fm->setParameter("shadowLift", p.shadowLift);
    fm->setParameter("shadowTint", float3(p.shadowTint.x, p.shadowTint.y, p.shadowTint.z));
    _fxaa.mi->setParameter("enabled", p.fxaaEnabled);
    _bright.mi->setParameter("threshold", p.bloomThreshold);
}

- (void)capturePostcard:(void (^)(NSData *, NSInteger, NSInteger))completion {
    if (!_postReady || _postcard) { completion(nil, 0, 0); return; }
    _postcard = [completion copy];
}

- (void)readPostcard {
    auto completion = _postcard;
    _postcard = nil;
    auto& target = _targets.at("ldr");
    const int w = target.w, h = target.h;
    const size_t size = size_t(w) * h * 4;
    void *pixels = malloc(size);
    if (!pixels) { completion(nil, 0, 0); return; }
    // Keep the callback independent of the renderer lifetime.
    void (^done)(NSData *) = ^(NSData *data) { completion(data, w, h); };
    Texture::PixelBufferDescriptor buffer(pixels, size, Texture::Format::RGBA, Texture::Type::UBYTE,
        [](void *bytes, size_t length, void *user) {
            void (^callback)(NSData *) = (__bridge_transfer void (^)(NSData *))user;
            NSData *image = [NSData dataWithBytesNoCopy:bytes length:length freeWhenDone:YES];
            dispatch_async(dispatch_get_main_queue(), ^{ callback(image); });
        }, (__bridge_retained void *)[done copy]);
    _renderer->readPixels(target.rt, 0, 0, w, h, std::move(buffer));
}

- (BOOL)renderFrame {
    if (!_postReady) return NO;
    bool drew = _renderer->beginFrame(_swapChain);
    if (drew) {
        _renderer->render(_view);
        if (_post.bloomOn || _bloomPrimeFrames > 0) {
            if (_bloomPrimeFrames > 0) _bloomPrimeFrames--;
            _renderer->render(_bright.view);
            _renderer->render(_blurH1.view);
            _renderer->render(_blurV1.view);
            _renderer->render(_blurH2.view);
            _renderer->render(_blurV2.view);
        }
        _renderer->render(_final.view);
        _renderer->render(_fxaa.view);
        if (_postcard) [self readPostcard];
        _renderer->endFrame();
    }
    return drew;
}

@end
