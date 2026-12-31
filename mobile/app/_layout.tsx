import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

/** The root of the app. Each route group draws its own header, so this one draws none. */
export default function RootLayout() {
  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
