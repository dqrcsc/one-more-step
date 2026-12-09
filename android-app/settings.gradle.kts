pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        mavenLocal()
        google()
        mavenCentral()
    }
}

rootProject.name = "OneMoreStep"
include(":app")
include(":core:net-proxy")
include(":core:ai-engine")

val siblingSmartProxyDir = file("../../smart-net-proxy")
if (siblingSmartProxyDir.isDirectory && file("../../smart-net-proxy/settings.gradle.kts").isFile) {
    includeBuild(siblingSmartProxyDir)
}
