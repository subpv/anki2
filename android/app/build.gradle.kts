// Card for Android: a Trusted Web Activity. It opens the Card website full-screen in Chrome,
// so the app always shows the current version of the site and logins work as in the browser.
plugins {
    id("com.android.application")
}

// Override with -PcardHost=… to point the app at another server.
val cardHost = (findProperty("cardHost") as String?) ?: "card.maidev.dk"
val launchUrl = "https://$cardHost/"

android {
    namespace = "dk.maidev.card"
    compileSdk = 35

    defaultConfig {
        applicationId = "dk.maidev.card"
        minSdk = 23
        targetSdk = 35
        versionCode = ((findProperty("versionCode") as String?) ?: "1").toInt()
        versionName = (findProperty("versionName") as String?) ?: "1.0"
        manifestPlaceholders["hostName"] = cardHost
        resValue("string", "launch_url", launchUrl)
        resValue(
            "string", "asset_statements",
            """[{ "relation": ["delegate_permission/common.handle_all_urls"], "target": { "namespace": "web", "site": "https://$cardHost" } }]""",
        )
    }

    // The release key comes from environment variables (GitHub secrets in CI), never from the repository.
    val keystore = System.getenv("CARD_KEYSTORE")
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("CARD_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("CARD_KEY_ALIAS") ?: "card"
                keyPassword = System.getenv("CARD_KEY_PASSWORD") ?: System.getenv("CARD_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
}
