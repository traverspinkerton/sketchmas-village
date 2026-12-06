plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// API base URL. Debug talks to `pnpm dev` on the Mac through the emulator's host alias;
// release talks to the production deployment (README.md "Deploy").
// Override with -PsvApiBase=http://192.168.x.x:1337 (e.g. for a physical phone on the LAN).
val devApiBase = (project.findProperty("svApiBase") as String?) ?: "http://10.0.2.2:1337"
val prodApiBase = "https://sketchmasvillage-website-prod-lgjnpndyjpwuhqkf.traversp.workers.dev"

android {
    namespace = "app.sketchvillage.android"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.sketchvillage.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        ndk {
            // Filament ships native libs for these ABIs.
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    buildTypes {
        debug {
            buildConfigField("String", "API_BASE", "\"$devApiBase\"")
        }
        release {
            buildConfigField("String", "API_BASE", "\"$prodApiBase\"")
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // The shared rendering assets are referenced in place (never copied into android/):
    //   ../shared/materials/android/*.filamat -> assets root (sv_clay.filamat, ...)
    //   ../shared/assets/**                  -> assets root (manifest.json, world/, characters/, themes/)
    sourceSets {
        getByName("main") {
            assets.srcDirs(
                rootProject.file("../shared/materials/android"),
                rootProject.file("../shared/assets"),
            )
        }
    }

    androidResources {
        // Read straight into direct buffers; skip zip inflation for the big binaries.
        noCompress += listOf("glb", "filamat")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation(libs.filament.android)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.camerax.core)
    implementation(libs.camerax.camera2)
    implementation(libs.camerax.lifecycle)
    implementation(libs.camerax.view)
    implementation(libs.zxing.core)

    testImplementation(libs.junit)
}
