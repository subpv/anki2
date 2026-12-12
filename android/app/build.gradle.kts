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
        // Never change the applicationId: installed apps and the BrochStore know the app by it.
        applicationId = "dk.maidev.card"
        minSdk = 23
        targetSdk = 35
        // Set by the release workflow from the Git tag: v1.2.3 -> name "1.2.3", code 1*10000 + 2*100 + 3 = 10203.
        versionCode = (System.getenv("APP_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("APP_VERSION_NAME") ?: "0.0.0-dev"
        manifestPlaceholders["hostName"] = cardHost
        resValue("string", "launch_url", launchUrl)
        resValue(
            "string", "asset_statements",
            """[{ "relation": ["delegate_permission/common.handle_all_urls"], "target": { "namespace": "web", "site": "https://$cardHost" } }]""",
        )
    }

    // The release key comes from environment variables (Gitea secrets in the release workflow), never from
    // the repository. The key password is the same as the keystore password.
    val keystore = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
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
