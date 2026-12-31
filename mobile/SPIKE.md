# The iPhone spike: runbook

This is milestone 1 of [the mobile plan](../docs/v2/mobile-v1-plan.md). Before the real app is built, three things are measured on the real iPhone:

1. A 10,000-line diff in FlashList reads and scrolls well.
2. The event stream works through Tailscale Serve.
3. A key behind Face ID signs a request.

Everything is built and has run in the iOS Simulator. What is left needs the phone in hand and takes one sitting of about 30 minutes: install the app, start the test server, point Tailscale Serve at it, then fill in the three tables below.

Run every command from the `mobile/` folder unless a step says otherwise.

## What is here

| Path | What it is |
| --- | --- |
| `app/(spike)/` | The spike's screens: a menu, the diff, the event stream and the key |
| `spike/` | The code behind those screens |
| `spike-server.mjs` | The test server. Plain Node, no dependencies, listens on `127.0.0.1` only |
| `scripts/spike-diff.mjs` | Builds the 10,000-row diff from this repository's history into `.spike-data/diff.json` |
| `scripts/check-spike-*.mjs` | Checks that run the server and the screens' logic under Node |
| `.spike-data/measurements.jsonl` | Every number the app shows is also posted to the server and added here. Git ignores it. |

The rest of `mobile/` (`app/_layout.tsx`, `app.config.ts`, `package.json`, `tsconfig.json`) is the project the real app is built on, and stays. [Deleting the spike](#deleting-the-spike) lists what to remove afterwards.

## What the Simulator showed, and what it cannot show

SIMULATOR_RESULTS

## 1. Put the app on the iPhone

Do this part once. The build is a release build: it carries its JavaScript inside it, so it runs with no cable and no development server, and its speed is the speed the real app would have.

### Prepare the phone

1. Connect the iPhone to this Mac with a cable and unlock it.
2. On the phone, answer **Trust** to "Trust This Computer?" and enter the passcode.
3. Turn on Developer Mode: **Settings > Privacy & Security > Developer Mode**, switch it on, and restart when asked. After the restart, choose **Turn On** and enter the passcode. The Developer Mode row only appears once the phone has been connected to a Mac that has Xcode.
4. Install Tailscale on the phone if it is not there, and sign in to the same tailnet as this Mac.

### Prepare the project

5. Install the packages and generate the native project. `ios/` is generated and is not tracked.

   ```sh
   export EXPO_NO_TELEMETRY=1
   npm ci
   npx expo prebuild --platform ios
   ```

6. Choose the signing team. The team's ID must not be written into a tracked file, so it goes in `mobile/.env.local`, which git ignores.

   1. Open Xcode, go to **Settings > Accounts** and add your Apple Account if it is not listed. A free account is enough. An app signed with one runs for seven days.
   2. Open the project: `open ios/revdoc.xcworkspace`.
   3. Select the **revdoc** project in the left column, then the **revdoc** target, then **Signing & Capabilities**. Tick **Automatically manage signing** and pick your team under **Team**. Xcode makes the certificate and the profile. If it says the bundle identifier is not available, see the note below.
   4. Read the team's ID back out of the generated project and keep it:

      ```sh
      grep -m1 "DEVELOPMENT_TEAM = " ios/revdoc.xcodeproj/project.pbxproj
      echo "APPLE_TEAM_ID=<the ten characters it printed>" >> .env.local
      ```

      With that line in place, `npx expo prebuild` writes the team into the project every time it generates it.

   A free account can only use a bundle identifier that no other account has registered. If Xcode refuses `dev.revdoc.mobile`, add `MOBILE_BUNDLE_ID=<an identifier of your own>` to `.env.local` and run `npx expo prebuild --platform ios` again.

### Build and install

7. With the phone connected and unlocked, run the one command:

   ```sh
   EXPO_NO_TELEMETRY=1 npx expo run:ios --device --configuration Release
   ```

   It lists the connected devices. Pick the iPhone. The first build takes about five minutes.

   This command has not been run against a real phone. Expo's command line warns that it does not know the device list format of Xcode 27.3 ("Unexpected devicectl JSON version"), so installing may fail after the build succeeds. If it does, install from Xcode instead: in the open workspace choose **Product > Scheme > Edit Scheme > Run > Build Configuration > Release**, pick the iPhone in the toolbar, and press Run.

8. The first time the app is opened the phone refuses it as from an untrusted developer. Go to **Settings > General > VPN & Device Management**, select your developer app entry, and choose **Trust**. Then open **revdoc**.

The cable can come out now.

## 2. Start the test server and reach it from the phone

The server listens on `127.0.0.1` and nowhere else. The phone reaches it through Tailscale Serve, which runs on this Mac and passes requests on. The server never starts or changes Tailscale. Those commands are yours to run, and nobody ran them while this was built.

1. Start the server in a terminal and leave it running. It prints its token.

   ```sh
   node spike-server.mjs
   ```

   `SPIKE_TOKEN=<something short>` in front of the command sets a token that is easier to type.

2. In a second terminal, look at what Tailscale Serve already carries. Port 443 on this Mac serves something else. Leave it alone, and never run `tailscale serve reset`.

   ```sh
   tailscale serve status
   ```

3. Add the test server on port 7443, the port the plan chose because Tailscale Funnel cannot publish it:

   ```sh
   tailscale serve --bg --https=7443 http://127.0.0.1:8787
   tailscale serve status
   ```

   The second command should now show both port 443, unchanged, and port 7443. It also shows this Mac's address on the tailnet, of the form `https://<machine>.<tailnet>.ts.net:7443`.

4. On the phone, open **revdoc**. On the first screen enter that address and the token, then press **Check the server**.

   To avoid typing, restart the server with the address and it prints a link that sets both: `SPIKE_PUBLIC_URL=https://<machine>.<tailnet>.ts.net:7443 node spike-server.mjs`. Copy the `revdoc:///?server=...` link, paste it into Safari's address bar on the phone (the Mac's clipboard reaches the phone when both use the same Apple Account), and choose **Open**.

5. Read the result on the phone and the `[req]` lines in the server's terminal, and fill in this table. The plan assumes Tailscale Serve keeps the `Host` header, and the device listener will refuse any request that carries an `Origin`.

   | Question | Where to look | Result |
   | --- | --- | --- |
   | Does Tailscale Serve accept port 7443? | Step 3 | |
   | Does the check succeed, and how long is the round trip? | Phone: "Answered in" | |
   | Is the token passed through? | Phone: "Token" says accepted | |
   | What `Host` does the server see? The plan expects `<machine>.<tailnet>.ts.net:7443`. | Phone: "Host the server saw", and `"host"` in the `[req]` line | |
   | Is there an `Origin` header? The plan expects none. | `"origin"` in the `[req]` line | |
   | Which headers does Tailscale add? | `"forwarded"` in the `[req]` line | |
   | Does `remote` stay `127.0.0.1`? | `"remote"` in the `[req]` line | |
   | How far apart are the two clocks? | Phone: "Server clock ahead of this device by" | |

   The plan also assumes Funnel refuses port 7443. No screen tests that. Tailscale's documentation lists the ports Funnel allows.

SCREEN_SECTIONS

## After the sitting

1. Turn off what you added to Tailscale Serve, and check that port 443 is still there:

   ```sh
   tailscale serve --https=7443 off
   tailscale serve status
   ```

2. Stop the server with Ctrl-C.
3. The numbers the app posted are in `.spike-data/measurements.jsonl`, one JSON object per line, with `screen` and `name` saying which measurement each is.
4. Copy the filled-in tables into the plan's milestone 1, or wherever the decision is recorded.

To remove the app, press and hold its icon on the phone and choose **Remove App**. That also deletes the key.

SIMULATOR_SECTION

## Deleting the spike

Once the phone has been measured, remove:

- `mobile/app/(spike)/` and `mobile/spike/`
- `mobile/spike-server.mjs`, `mobile/scripts/` and this file
- the `spike:server` and `spike:diff` scripts in `mobile/package.json`
- `/.spike-data/` from `mobile/.gitignore`, and the folder itself
- the packages only the spike uses, if the real app has not taken them up: `lowlight`, `highlight.js`, `@noble/curves`, `@noble/hashes`, `expo-crypto`, `expo-local-authentication` (it exists only for the Simulator's stand-in) and `react-native-reanimated` with `react-native-worklets` (they count frames on the UI thread)

Then add the real `mobile/app/index.tsx`.
