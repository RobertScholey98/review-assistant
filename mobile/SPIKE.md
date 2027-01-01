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

These ran on 2026-12-31 in an iPhone 17 Pro simulator (iOS 26.1), against the test server on `127.0.0.1`, in a development build and in a release build.

| Assumption | What was shown | How |
| --- | --- | --- |
| The app builds and runs | Debug and release builds for the Simulator succeed. All three screens work in both. | `npx expo run:ios --device "iPhone 17 Pro"`, and the same with `--configuration Release` |
| The highlighter runs under Hermes | highlight.js 11.13.0 through lowlight 3.3.0, the desktop's versions, gives the same output under Hermes as under Node: all 37 grammars of lowlight's `common` set and the first 300 rows of each of the five changes, digest `c8be8ab3`, no grammar failed. True of the development build and of the release build, whose bundle is Hermes bytecode. | The diff screen's self-test, then `node scripts/check-spike-syntax.mjs --compare` |
| FlashList holds a 10,000-line diff | 10,000 rows in five changes drew their first rows 101 ms after the request was sent. A scripted scroll of 4,000 points a second, six seconds in each change, dropped 0 of 1,800 UI frames and showed no blank space. | The diff screen's scroll test, release build |
| `expo/fetch` reads an event stream | Events arrived one a second with a median lag of 1 ms and none in a burst. After a 10 s disconnect the app sent `Last-Event-ID`, 11 events were replayed and none was missed. After 40 s in the background nothing was missed. After a server restart the app reported the reset. | The event screen, release build |
| A pure JavaScript key signs a request Node accepts | Ed25519 from `@noble/curves` 2.5.2 under Hermes. The server, which verifies with `node:crypto`, accepted the signed request, refused the same request sent twice (409) and refused a changed body (401). | The key screen, release build |
| The lock | With an enrolled face: a face that does not match releases no key, 4 s in the background keeps the key, 15 s with the limit set to 10 s drops it and asks again. | The key screen with its Simulator stand-in, both builds |
| Android | `npx expo prebuild --platform android` succeeds. Nothing was built for Android, because no Android SDK is installed here. | That command |

What the Simulator cannot show:

- **The Keychain's Face ID prompt.** The Simulator's Keychain hands over a protected value without asking. The read took 14 ms and showed nothing. The lock was exercised through a stand-in that asks with `expo-local-authentication` first. On the phone the stand-in stays off, and the prompt on opening the app is the thing to see.
- **Scrolling and memory.** The frame counts, blank space, time to first row and memory came from this Mac's processor at 60 frames a second. A phone with a 120 Hz screen has half the time for each frame. These numbers say the code works. They say nothing about how the phone will feel.
- **Signing speed.** 5 ms a signature is this Mac's speed. Expect the phone to be slower.
- **Tailscale from the phone.** The app's requests went straight to `127.0.0.1`. Tailscale Serve was tried separately, from this Mac to its own tailnet name with a throwaway server: it accepts port 7443, keeps the `Host` header (with `:7443` on it) and passes events on as they are sent. The [plan](../docs/v2/mobile-v1-plan.md#device-access) has the details. The same from the phone, on Wi-Fi and on the mobile network, is still to see.
- **What iOS does to a stream in the background.** In the Simulator the stream stayed open while the app was suspended and delivered what had queued on return. A phone on a tailnet may drop it. Both paths are handled, and only the first was seen.
- **Installing on a phone.** Done since, on 2027-01-01. Step 7 has what worked and what did not.

## 1. Put the app on the iPhone

Do this part once. The build is a release build. It carries its JavaScript inside it, so it runs with no cable and no development server, and its speed is the speed the real app would have.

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

   If Xcode already has your Apple Account, nothing needs doing in Xcode. Read the team's ID from Xcode's settings, put it in `.env.local` and go to step 7, whose build makes the certificate's profile itself:

   ```sh
   defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier | grep teamID
   echo "APPLE_TEAM_ID=<the ten characters it printed>" >> .env.local
   npx expo prebuild --platform ios
   ```

   Otherwise:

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

7. With the phone connected and unlocked, build and install. `xcrun devicectl list devices` prints the phone's identifier.

   ```sh
   PHONE=<the phone's identifier>
   xcodebuild -workspace ios/revdoc.xcworkspace -scheme revdoc -configuration Release \
     -destination "id=$PHONE" -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
   xcrun devicectl device install app --device $PHONE \
     ~/Library/Developer/Xcode/DerivedData/revdoc-*/Build/Products/Release-iphoneos/revdoc.app
   ```

   On 2027-01-01 this built in about three minutes and installed on an iPhone 17 Pro Max with iOS 27.2.1, from Xcode 27.3 with a free account. The two `-allowProvisioning` flags let Xcode register the phone and make the profile, which a first install needs.

   `npx expo run:ios --device --configuration Release` does not do a first install. It warns that it does not know the device list format of Xcode 27.3 ("Unexpected devicectl JSON version"), and it builds without `-allowProvisioningUpdates`, so with no profile yet the build stops at "No profiles for 'dev.revdoc.mobile' were found" before anything is compiled. Whether it installs once a profile exists was not tried.

8. The first time the app is opened the phone refuses it as from an untrusted developer. Go to **Settings > General > VPN & Device Management**, select your developer app entry, and choose **Trust**. Then open **revdoc**.

The cable can come out now, unless the phone is to be driven from this Mac.

### Driving the phone from this Mac

With the cable in and the phone unlocked, the links that run the screens in the Simulator ([below](#running-it-in-the-simulator)) work on the phone too, and the screen can be read back:

```sh
xcrun devicectl device process launch --device $PHONE --terminate-existing \
  --payload-url "revdoc:///diff?auto=1" dev.revdoc.mobile
xcrun devicectl device capture screenshot --device $PHONE --destination /tmp/phone.png
```

The phone asks nothing before it opens the link. Every launch brings the app to the front, over whatever was open. `--terminate-existing` starts the app again, so a stored key is read again and Face ID asks. Whether a link reaches an app that is already running, without that flag, was not established.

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

5. Read the result on the phone and the `[req]` lines in the server's terminal, and fill in this table. From this Mac, Tailscale Serve kept the `Host` header, with `:7443` on it, and added `Tailscale-User-Login`, `Tailscale-User-Name` and `X-Forwarded-For`. The table is for what the phone shows. The device listener will refuse any request that carries an `Origin`.

   | Question | Where to look | Result |
   | --- | --- | --- |
   | Does Tailscale Serve accept port 7443? | Step 3 | Yes, beside port 443, which was left as it was |
   | Does the check succeed, and how long is the round trip? | Phone: "Answered in" | |
   | Is the token passed through? | Phone: "Token" says accepted | |
   | What `Host` does the server see? The plan expects this Mac's tailnet name, `<machine>.<tailnet>.ts.net`, with or without `:7443`. | Phone: "Host the server saw", and `"host"` in the `[req]` line | |
   | Is there an `Origin` header? The plan expects none. | `"origin"` in the `[req]` line | |
   | Which headers does Tailscale add? | `"forwarded"` in the `[req]` line | |
   | Does `remote` stay `127.0.0.1`? | `"remote"` in the `[req]` line | |
   | How far apart are the two clocks? | Phone: "Server clock ahead of this device by" | |

   The plan also assumes Funnel refuses port 7443. No screen tests that. Tailscale's documentation lists the ports Funnel allows.

   **The first sitting, 2027-01-01, stopped here.** The check failed on the phone with "A server with the specified hostname could not be found", and no request from the phone reached the server. The same check was pointed at three other addresses, by link:

   | The app asked for | What it said | What that shows |
   | --- | --- | --- |
   | A public site | An answer that was not the server's | Ordinary names are found, and the internet is reached |
   | `https://<this Mac's tailnet IP>:7443` | "A TLS error caused the secure connection to fail" | The phone reaches Serve on port 7443. The certificate is for the name, so an address is refused, as the plan expects. |
   | This Mac's tailnet name, on 7443 | The hostname could not be found | The name is not looked up |
   | Another machine's tailnet name | The hostname could not be found | No tailnet name is, not only this Mac's |

   Tailscale on the phone was connected and answered this Mac's pings, the phone was in the same tailnet under the same user, MagicDNS was on for the tailnet, and the phone's owner reported **Use Tailscale DNS settings** as on. Why the names were not found is not known. A DNS profile on the phone and iCloud Private Relay were not ruled out, and neither was a Tailscale connection that needed starting again after the setting changed. Nothing below this point has been measured on the phone.

## 3. Screen 1: the large diff

The diff is real: five files from this repository's history in TypeScript, TSX, Markdown and JavaScript, 10,000 rows in all. The third change, `docs/design.md`, has paragraphs of up to 11,545 characters on one line, which wrap to several screens each. It is the hardest content in the list.

1. Open **1. Large diff**. It loads at once. The line under the buttons says how long the first rows took.
2. Read it as you would review it. Scroll slowly, then fling as fast as you can, in each of the five changes. Look for:
   - blank space where rows have not been drawn yet, and how long it lasts;
   - the header at the top, which should change from "Change 1 of 5" to "Change 2 of 5" exactly where the next file begins;
   - long lines wrapping inside the screen, with their line numbers staying beside the first line;
   - colour appearing on the rows in view soon after the list stops.
3. Press **Numbers**. **Last scroll** shows the fling you just made: frames counted and dropped on the UI thread and in JavaScript, the display's frame time (8.3 ms on a 120 Hz phone), the peak speed, and how long blank space was in view.
4. Press **Scroll test** and leave the list alone for about 45 seconds. It scrolls six seconds through each change at 4,000 points a second, then jumps between the changes. The result is under **Scroll test** in the panel.
5. Turn **Colour** off and run the scroll test again, to see what the highlighter costs.
6. In the panel press **Fetch as identity, gzip and brotli**, to see what compression saves over Tailscale.
7. Under **Highlighter** press **Run the highlighter self-test**. The digest must read `c8be8ab3` with 0 failures, which is what Node gives.
8. Note **JavaScript heap only** under **Engine and memory**. Press **Load again** five times and note it again. It should not keep growing.
9. For the whole app's memory, connect the cable, and in Xcode choose **Debug > Attach to Process > revdoc** and read the memory gauge in the Debug navigator. This is optional.

| Measurement | Where | Simulator, release build | Phone |
| --- | --- | --- | --- |
| Headers received | Numbers > Time to first row | 2 ms | |
| Body read | same | 9 ms | |
| Rows built | same | 31 ms | |
| First rows drawn | same | 101 ms | |
| On the wire | same | 220.9 KB of 920.3 KB (gzip) | |
| Fetch as identity, gzip, brotli | Numbers > Compression | not run | |
| Display frame | Numbers > Last scroll | 16.7 ms | |
| Scroll test, colour on: UI frames dropped, longest frame | Numbers > Scroll test | 0 of 1,800, 16.7 ms | |
| Scroll test, colour on: JavaScript frames dropped, longest | same | 23 of 1,786, 46 ms | |
| Scroll test, colour on: blank space | same | 0 ms | |
| Jumps between changes, until rows were drawn | same | 57 to 75 ms | |
| Right header after every jump | same | yes | |
| Scroll test, colour off: UI frames dropped, blank space | same | not run | |
| A fling by hand: peak speed, UI frames dropped, blank space | Numbers > Last scroll | cannot be made | |
| Slowest chunk to colour | Numbers > Highlighter | 34 ms for 197 rows | |
| Self-test digest and failures. Node gives `c8be8ab3`. | Numbers > Highlighter | `c8be8ab3`, 0 failures | |
| JavaScript heap after the scroll test | Numbers > Engine and memory | 22.4 MB | |
| JavaScript heap after five more loads | same | not run | |
| Does it read well enough to review code on? | Your judgement | | |

## 4. Screen 2: the event stream

The server makes one event a second, whether or not anyone listens, and keeps the last 600. Each has a number and the server's time stamp. The screen shows each event's stamp beside the time it arrived, so anything in between that holds events back shows as events arriving together.

1. Open **2. Event stream**. The address is the server's with `/events` on the end. Press **Connect**.
2. Watch for a minute. One row should appear each second. **In a burst** should stay at 0 and **Lag** should stay small and steady. If Tailscale Serve buffers the stream, rows arrive several at once, the burst count rises and the lag climbs to seconds.
3. Go to the home screen for a minute, then come back. Read the newest line of the log. It says how long the app was away, what happened to the old stream, how many events were replayed, and whether any were missed. **Missed** must stay 0.
4. Lock the phone for six minutes with the app in front, unlock, and read the log again.
5. Press **Disconnect**, wait ten seconds, press **Connect**. The log should say that about ten events were replayed and nothing was missed.
6. In the server's terminal each connection prints `[events] open` with the `cursor` it received. That cursor is the `Last-Event-ID` header, so it shows the header survives Tailscale Serve.
7. Turn off Wi-Fi on the phone and repeat steps 2 and 3 over the mobile network.
8. Optional: stop the server with Ctrl-C and start it again while the app is connected. The log should say the server could not replay, with the reason "epoch".

| Measurement | Where | Simulator, release build | Phone, Wi-Fi | Phone, mobile network |
| --- | --- | --- | --- | --- |
| Headers after, first bytes after | Figures | 4 ms, 6 ms | | |
| Lag over a minute: median, 95th, worst | Figures | 1, 2, 2 ms | | |
| Events in a burst | Figures | 0 | | |
| Longest gap between arrivals | Figures | 1,003 ms | | |
| A minute on the home screen: what the log says about the old stream | Log | still open, delivered 41 events on return | | |
| A minute on the home screen: replayed, missed | Log | 0 replayed, 0 missed | | |
| Six minutes locked: old stream, replayed, missed | Log | not run | | |
| Disconnect for 10 s: replayed, missed | Log | 11 replayed, 0 missed | | |
| Server restart: reset reported | Log | yes, "epoch" | | |
| `cursor` in `[events] open` matches the last event ID | Server terminal | yes | | |

## 5. Screen 3: the key

The key is an Ed25519 pair made in JavaScript. The private half is stored in the Keychain so that reading it needs Face ID. The app reads it once, when it opens, keeps it in memory, and drops it after five minutes in the background.

Leave **Ask through LocalAuthentication first** off. It exists for the Simulator only.

1. Open **3. Signing key**. **A face or fingerprint can be used** must say yes.
2. Press **Generate a key**. Storing a key should not ask for Face ID on iOS. The screen shows how long the first public key took (it includes building the curve's tables), a second one, and the store.
3. Press **Sign and send**. The server should say `200 ok`. Then press **Send the same request again**, which the server should refuse as `409 replayed`, and **Send it with a changed body**, which it should refuse as `401 bad_signature`. Each line says whether the expectation was met.
4. Press **Time 20 signatures**.
5. **The Face ID prompt.** Close the app completely: swipe up from the bottom, pause, and flick the app's card away. Open it again. Face ID should ask at once, before any screen shows. Look at the phone. The app should open. On the key screen, **Last read** says how long the read took and that it was asked through the keychain, and **Reads started this run** says 1.
6. **Moving around does not ask again.** Open the other two screens and come back. **Reads started this run** must still say 1.
7. **A face that does not match.** Close the app completely and open it with the camera covered. iOS offers to try again. Choose **Cancel**. The app should show **Locked** with the reason, and no screen behind it can be used. **Unlock** asks again.
8. **The background limit.** Press **Drop after 10 seconds**. Go to the home screen for five seconds and come back: no prompt. Go for fifteen seconds and come back: the app is locked, Face ID asks, and **Last drop** says how long the app was away. Press **Drop after 5 minutes** to put the limit back.
9. Optional: with the limit at five minutes, leave the app in the background for six minutes and come back. Face ID should ask.

| Measurement | Where | Simulator, release build | Phone |
| --- | --- | --- | --- |
| Storing a key asks for Face ID | Step 2 | no | |
| First public key, then a second | Generate | 120 ms, 2.3 ms | |
| Stored in | Generate | 19 ms | |
| One signature | Sign and send | 5.2 ms | |
| 20 signatures: first, median, slowest | Time 20 signatures | 6.0, 5.0, 5.8 ms | |
| First signature after the app starts | Sign and send, straight after opening the app | 126 ms | |
| Server said, and clock difference | Sign and send | 200 ok, 8 ms | |
| Same request again is refused | Step 3 | 409 replayed | |
| Changed body is refused | Step 3 | 401 bad_signature | |
| Opening the app asks for Face ID once | Step 5 | cannot be shown: the Simulator's Keychain does not ask | |
| How long the read took, prompt included | Last read | 14 ms, with no prompt | |
| Other screens do not ask again | Step 6 | reads stayed at 1 | |
| A face that does not match is refused, and what the lock screen says | Step 7 | refused, through the stand-in | |
| 5 s in the background keeps the key | Step 8 | kept, through the stand-in | |
| 15 s with a 10 s limit drops it and asks | Step 8 | dropped after 14.5 s, through the stand-in | |
| Global `crypto.getRandomValues` | Key section | absent | |

Hermes has no global `crypto.getRandomValues`, so `@noble/curves` multiplies without blinding the secret scalar. The signatures are the same. Whether the real app should give it a random source is a decision still to make.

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

## Running it in the Simulator

Nothing can tap the Simulator from a script, so every action has a link, and every result is posted to the test server, which prints it as an `[app]` line.

1. Build and start. `SIM` is the simulator's identifier from `xcrun simctl list devices`.

   ```sh
   export EXPO_NO_TELEMETRY=1
   npm ci
   npx expo prebuild --platform ios
   npx expo run:ios --configuration Release --device "iPhone 17 Pro" --no-bundler
   SPIKE_TOKEN=simtoken node spike-server.mjs
   ```

2. Let links open the app without asking. iOS shows "Open in revdoc?" until the scheme is approved, and it reads the approval only when the simulator boots:

   ```sh
   xcrun simctl shutdown $SIM
   /usr/libexec/PlistBuddy -c 'Add :com.apple.CoreSimulator.CoreSimulatorBridge-->revdoc string dev.revdoc.mobile' \
     ~/Library/Developer/CoreSimulator/Devices/$SIM/data/Library/Preferences/com.apple.launchservices.schemeapproval.plist
   xcrun simctl boot $SIM
   ```

3. Open a screen and let it run itself:

   ```sh
   xcrun simctl openurl $SIM "revdoc:///?auto=check&server=http%3A%2F%2F127.0.0.1%3A8787&token=simtoken"
   xcrun simctl openurl $SIM "revdoc:///diff?auto=1"
   xcrun simctl openurl $SIM "revdoc:///events?auto=1"
   xcrun simctl openurl $SIM "revdoc:///events?auto=disconnect"
   xcrun simctl openurl $SIM "revdoc:///key?auto=generate"
   ```

   A link that is opened twice does nothing the second time. Add `&n=2` (`&run=2` on the diff screen) to repeat it. The comment at the top of each screen's file lists its other parameters.

4. Compare the highlighter under Hermes with Node, after `diff?auto=1` has finished:

   ```sh
   node scripts/check-spike-syntax.mjs --compare
   ```

5. Exercise the lock. The Simulator's Keychain does not ask, so turn on the stand-in and shorten the limit, then start the app again:

   ```sh
   xcrun simctl spawn $SIM notifyutil -s com.apple.BiometricKit.enrollmentChanged 1
   xcrun simctl spawn $SIM notifyutil -p com.apple.BiometricKit.enrollmentChanged
   xcrun simctl openurl $SIM "revdoc:///key?askFirst=1&dropAfter=10"
   xcrun simctl terminate $SIM dev.revdoc.mobile && xcrun simctl launch $SIM dev.revdoc.mobile
   xcrun simctl spawn $SIM notifyutil -p com.apple.BiometricKit_Sim.pearl.nomatch   # a face that does not match
   xcrun simctl spawn $SIM notifyutil -p com.apple.BiometricKit_Sim.pearl.match     # one that does
   ```

   To put the app in the background and bring it back: `xcrun simctl launch $SIM com.apple.Preferences`, wait, `xcrun simctl launch $SIM dev.revdoc.mobile`.

6. The checks that need no simulator:

   ```sh
   node scripts/check-spike-server.mjs
   node scripts/check-spike-events.mjs
   node scripts/check-spike-signing.mjs
   node scripts/check-spike-diff.mjs
   npm run typecheck
   ```

For a development build, leave out `--configuration Release` and `--no-bundler`. Its timings are several times slower and are not worth recording.

## Deleting the spike

Once the phone has been measured, remove:

- `mobile/app/(spike)/` and `mobile/spike/`
- `mobile/spike-server.mjs`, `mobile/scripts/` and this file
- the `spike:server` and `spike:diff` scripts in `mobile/package.json`
- `/.spike-data/` from `mobile/.gitignore`, and the folder itself
- the packages only the spike uses, if the real app has not taken them up: `lowlight`, `highlight.js`, `@noble/curves`, `@noble/hashes`, `expo-crypto`, `expo-local-authentication` (it exists only for the Simulator's stand-in) and `react-native-reanimated` with `react-native-worklets` (they count frames on the UI thread)

Then add the real `mobile/app/index.tsx`.
