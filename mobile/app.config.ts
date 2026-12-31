import type { ExpoConfig } from "expo/config";

// The signing team belongs to whoever builds the app, so it is read from the environment and never written here.
// Expo's command line also reads mobile/.env.local, which git ignores. SPIKE.md says how to find the team's ID.
const team = process.env.APPLE_TEAM_ID;

// A free Apple account can only register an identifier nobody else holds. Set MOBILE_BUNDLE_ID when Xcode says this
// one is taken.
const identifier = process.env.MOBILE_BUNDLE_ID ?? "dev.revdoc.mobile";

const faceId = "revdoc reads its signing key when it opens, which needs Face ID.";

const config: ExpoConfig = {
  name: "revdoc",
  slug: "revdoc-mobile",
  scheme: "revdoc",
  version: "0.1.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: identifier,
    ...(team ? { appleTeamId: team } : {}),
    supportsTablet: false,
    infoPlist: {
      // Lets the display link run at 120 Hz on phones that have it. Without it the frame counters stop at 60.
      CADisableMinimumFrameDurationOnPhone: true,
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: identifier,
    adaptiveIcon: {
      backgroundColor: "#E6F4FE",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
  },
  plugins: [
    "expo-router",
    ["expo-secure-store", { faceIDPermission: faceId }],
    ["expo-local-authentication", { faceIDPermission: faceId }],
  ],
};

export default config;
