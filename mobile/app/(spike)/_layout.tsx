import { Stack, useGlobalSearchParams } from "expo-router";
import { useEffect } from "react";
import { KeyGate } from "../../spike/key/gate";
import { setSettings } from "../../spike/settings";
import { useTheme } from "../../spike/ui";

/**
 * The spike's screens (milestone 1 of docs/v2/mobile-v1-plan.md). Everything under this group, the `spike` folder,
 * spike-server.mjs and SPIKE.md is deleted once the phone has been measured.
 */
export default function SpikeLayout() {
  const theme = useTheme();
  // A link such as revdoc:///events?server=http%3A%2F%2F127.0.0.1%3A8787&token=abc sets the server without typing.
  const { server, token } = useGlobalSearchParams<{ server?: string; token?: string }>();
  useEffect(() => {
    if (server !== undefined || token !== undefined) {
      setSettings({ ...(server !== undefined ? { baseUrl: server } : {}), ...(token !== undefined ? { token } : {}) });
    }
  }, [server, token]);

  return (
    <KeyGate>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.card },
          headerTintColor: theme.text,
          contentStyle: { backgroundColor: theme.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: "Spike" }} />
        <Stack.Screen name="diff" options={{ title: "Large diff" }} />
        <Stack.Screen name="events" options={{ title: "Event stream" }} />
        <Stack.Screen name="key" options={{ title: "Signing key" }} />
      </Stack>
    </KeyGate>
  );
}
