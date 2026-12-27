# Couch Remote (menu bar app)

Use your phone as a trackpad, keyboard and media remote for this Mac.
Open the app on the Mac, tap the icon on your phone, and they connect. No Terminal, no PIN.

This is the app version. The original Terminal version lives in `../couch-remote` and is untouched;
the two use different ports (this one 8766, the original 8765), so both can run.

## Build it (once)

Double-click **Build.command**. It:

1. compiles the menu bar app (about 30 seconds),
2. puts `Couch Remote.app` in this folder, signs it and opens it,
3. makes this folder a git repository with a first commit.

If macOS refuses to open Build.command, run it once from Terminal instead:

    cd ~/Dev/couch-remote-app && ./Build.command

Then, one time only:

- **Accessibility:** macOS asks to let Couch Remote control the computer. Turn it on under
  System Settings > Privacy & Security > Accessibility.
- **Your phone:** the app shows a QR code. Scan it with the phone's camera, click **Allow** on the Mac,
  then on the phone tap Share > Add to Home Screen.

Drag `Couch Remote.app` to Applications or the Dock if you like. It's self-contained.

## Day to day

- Open **Couch Remote** on the Mac. A pointer icon appears in the menu bar.
- Tap the Home Screen icon on your phone. It connects by itself.
- Quit from the menu bar icon to turn it off.
- Tick **Open at Login** in the menu and it is already running whenever you sit down.
  Put the app where it will stay (Applications, say) before ticking it.
- If the Mac's display has gone to sleep, touching the trackpad on the phone wakes it.

Both devices need to be on the same Wi-Fi (or the Mac on the phone's hotspot).

## Trackpad gestures

| On the phone | On the Mac |
| --- | --- |
| Slide one finger | Move the pointer (slow is fine, fast travels further) |
| Tap | Click |
| Two-finger tap | Right-click |
| Double-tap, then slide | Drag |
| Slide two fingers | Scroll; a flick keeps coasting, touch the pad to stop it |
| Pinch | Zoom in or out, one step at a time (presses Cmd = or Cmd -) |
| Three-finger swipe left or right | Next or previous Space or full-screen app (presses Ctrl and an arrow) |
| Three-finger swipe up | Mission Control |
| Three-finger swipe down | The current app's windows (presses Ctrl and Down) |

Pinch and the three-finger swipes can be switched off in the phone's Settings tab.
Pointer speed and Pointer acceleration are sliders in the same tab. Acceleration is how much further
a fast swipe travels than a slow one; turn it down for a steadier, more predictable pointer
(at zero the pointer always moves the same distance for the same finger movement).
The swipes rely on the Mac's standard shortcuts under
System Settings > Keyboard > Keyboard Shortcuts > Mission Control; if you have changed those, the swipes follow suit or stop working.

## Menu bar

| Item | What it does |
| --- | --- |
| Status line | On, phone connected, or what's wrong |
| Connect a Phone… | QR code and address for a new phone |
| Copy Phone Address | Copies the address to paste or send |
| Open Accessibility Settings… | Jumps to the permission screen |
| Open at Login | Starts Couch Remote whenever you log in to the Mac |
| Forget All Phones… | Every phone must be allowed again |
| Quit Couch Remote | Turns it off |

## How phones are trusted

Each phone makes a random secret the first time it opens the page and keeps it.
The first time the Mac sees it, the Mac asks you to allow it and shows a 4-character code that
should match the one on the phone. After Allow, that phone connects without asking.
The Mac stores only a hash of the secret, in `~/Library/Application Support/Couch Remote/devices.json`.
"Unpair this phone" (phone Settings tab) or "Forget All Phones" (Mac menu) undoes it.

## Changing things

| To change | Edit | Then |
| --- | --- | --- |
| Gestures, phone layout, buttons | `server/public/index.html` | run Build.command |
| Connection rules, port | `server/server.js` | run Build.command |
| Menu bar, prompts, how events are posted | `app/main.swift` | run Build.command |

None of these need a new Accessibility approval. Build.command signs the app with a certificate
it makes on this Mac the first time it runs, and macOS ties the permission to that certificate
rather than to one exact build. (The first build after signing was added asks once more.)

The certificate lives in its own keychain file in
`~/Library/Application Support/Couch Remote/signing/`, apart from your login keychain.
If that folder is deleted, the next build makes a new certificate and macOS asks for Accessibility once.
If signing ever fails, the build says so and the app still works, but changes to `app/main.swift`
then need Accessibility approved again; the reason is in `build/sign.log`.

After changes, check the server with `node test/protocol.test.js` and the phone page's
touch handling with `node test/gestures.test.js` (Node 22+). Neither needs the app or a phone.

## Troubleshooting

- **Build failed:** the compiler messages are in `build/build.log`.
- **Pointer doesn't move:** check Accessibility is on for Couch Remote. If it is, turn it off and on, then quit and reopen the app.
- **macOS asks about the local network or incoming connections:** choose Allow, otherwise the phone can't reach the Mac.
- **Phone can't load the page:** is the app open (icon in the menu bar)? Same Wi-Fi? Try the numbered address from Connect a Phone.
- **"Port 8766 is in use":** the app is already running, or something else has the port.
- **Server log:** `~/Library/Application Support/Couch Remote/server.log`
