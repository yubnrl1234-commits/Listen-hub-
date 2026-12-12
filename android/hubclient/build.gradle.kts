plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    api(libs.kotlinx.serialization.json)
    api(libs.kotlinx.coroutines.core)
    api(libs.okhttp)

    testImplementation(libs.kotlin.test.junit5)
    testImplementation(libs.kotlinx.coroutines.test)
}

tasks.test {
    useJUnitPlatform()
    // The protocol vectors live at ../../docs/protocol-vectors from this module.
    // Run tests from the android project directory so ../docs/protocol-vectors resolves.
    workingDir = rootProject.projectDir
    testLogging {
        events("passed", "failed", "skipped")
        showStandardStreams = true
    }
}
