import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.io.File

buildscript {
    // AGP compiles Kotlin itself; this only picks the newer Kotlin.
    dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0") }
}

plugins { id("com.android.application") version "9.5.3" }

// install.sh hands these over. Without them the build works, with an example address and a debug key.
val server = providers.environmentVariable("GRAMTV_SERVER").getOrElse("http://192.0.2.1:1941")
require(Regex("^https?://[A-Za-z0-9.:-]+$").matches(server)) { "GRAMTV_SERVER must look like http://192.0.2.1:1941" }
val homeKey = providers.environmentVariable("GRAMTV_KEY_FILE").orNull
val homePassword = providers.fileContents(layout.file(providers.environmentVariable("GRAMTV_KEY_PASSWORD_FILE").map(::File)))
    .asText.map(String::trim).orNull
    ?: providers.environmentVariable("GRAMTV_KEY_PASSWORD").orNull
val build = providers.environmentVariable("GRAMTV_VERSION").getOrElse("dev")
val abi = providers.environmentVariable("GRAMTV_ABI").getOrElse("armeabi-v7a")

android {
    namespace = "gramtv.tv"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        applicationId = "gramtv.tv"
        minSdk = 30
        targetSdk = 30
        versionCode = 1
        versionName = build
        ndk { abiFilters += abi }
        buildConfigField("String", "SERVER", "\"$server\"")
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        if (homeKey != null) {
            create("home") {
                storeFile = file(homeKey)
                storePassword = homePassword
                keyAlias = "gramtv"
                keyPassword = homePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("home") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        // What the TV's Android 11 does not have. check.sh asks; the build for the TV does not wait for it.
        checkOnly += "NewApi"
        checkReleaseBuilds = false
    }
}

kotlin { compilerOptions { jvmTarget = JvmTarget.JVM_17 } }

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.11.2")
    implementation("androidx.media3:media3-ui:1.11.2")
    implementation("org.jellyfin.media3:media3-ffmpeg-decoder:1.9.0+1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20251224")
}
