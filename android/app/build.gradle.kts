plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Numéro de version : donné par la fabrication (GitHub : 1000 + numéro d'exécution), chaque APK remplace le précédent.
val buildNumber = (System.getenv("BUILD_NUMBER") ?: "1").toIntOrNull() ?: 1

android {
    namespace = "fr.neovation.neohome.tv"
    compileSdk = 34

    defaultConfig {
        applicationId = "fr.neovation.neohome.tv"
        minSdk = 26
        targetSdk = 34
        versionCode = buildNumber
        versionName = "0.1.$buildNumber"
    }

    // Clé de signature fixe (secrets du dépôt GitHub, voir .github/workflows/android.yml) : une nouvelle version
    // s'installe par-dessus l'ancienne. Sans elle (compilation locale), clé de debug.
    val keystore = System.getenv("CM_KEYSTORE_PATH")
    signingConfigs {
        if (keystore != null) {
            create("tv") {
                storeFile = file(keystore)
                storePassword = System.getenv("CM_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("CM_KEY_ALIAS")
                keyPassword = System.getenv("CM_KEY_PASSWORD")
            }
        }
    }

    // Deux formes de la même appli :
    //  - « box »   : l'accueil NeoHome (remplace celui de la box) + l'appli — fr.neovation.neohome.tv ;
    //  - « appli » : l'appli seule, à installer comme n'importe quelle autre, l'accueil de la box reste
    //                tel quel — fr.neovation.neohome.tv.app (les deux peuvent cohabiter).
    flavorDimensions += "forme"
    productFlavors {
        create("box") {
            dimension = "forme"
        }
        create("appli") {
            dimension = "forme"
            applicationIdSuffix = ".app"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (keystore != null) signingConfigs.getByName("tv") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.14"
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.06.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
