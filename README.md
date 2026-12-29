# Couch Remote (menu bar app)

Use your phone as a trackpad, keyboard and media remote for this Mac.
Open the app on the Mac, tap the icon on your phone, and they connect. No Terminal, no PIN.

The phone side is a web page the Mac serves, so there is nothing to install on the phone.
Developed and tested with an iPhone.

## What you need

- A Mac running macOS 12 or later (Open at Login needs macOS 13).
- [Node.js](https://nodejs.org), which runs the small server inside the app.
- Apple's command line tools, for the Swift compiler: `xcode-select --install`.

## Before you use it: the connection is not encrypted

The phone and the Mac talk over plain HTTP on your local network. Pairing decides which phones
may control the Mac, but anyone else on the same network who can watch its traffic could read
what you type, and could copy a paired phone's secret and use it.
Use it on a home network you trust, not on shared or public Wi-Fi, and don't type passwords through it
anywhere you wouldn't say them out loud.

## Build it (once)

Download or clone this repository, then double-click **Build.command**. It:

1. compiles the menu bar app (about 30 seconds),
2. puts `Couch Remote.app` in this folder, signs it and opens it,
3. if this folder isn't a git repository yet (you downloaded it as a ZIP), makes it one with a first commit.

If macOS refuses to open Build.command, run it once from Terminal instead, from this folder:

    ./Build.command

Then, one time only:

- **Accessibility:** macOS asks to let Couch Remote control the computer. Turn it on under
  System Settings > Privacy & Security > Accessibility.
- **Your phone:** the app shows a QR code. Scan it with the phone's camera, click **Allow** on the Mac,
  then on the phone tap Share > Add to Home Screen.
  The first time you open the Home Screen icon the Mac may ask you to allow the phone once more:
  on an iPhone the icon keeps its own storage, separate from Safari's, so it looks like a new phone.

Drag `Couch Remote.app` to Applications or the Dock if you like. It's self-contained.

## Day to day

- Open **Couch Remote** on the Mac. A pointer icon appears in the menu bar.
- Tap the Home Screen icon on your phone. It connects by itself.
- Quit from the menu bar icon to turn it off.
- Tick **Open at Login** in the menu and it is already running whenever you sit down.
  Put the app where it will stay (Applications, say) before ticking it.
- If the Mac's display has gone to sleep, touching the trackpad on the phone wakes it.
  If the Mac itself is asleep, the phone can't reach it.
- If the connection drops (Wi-Fi blip, phone locked, Mac restarted the server), the phone notices
  within a few seconds and reconnects by itself. Any mouse button it was holding is released.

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

## Remote tab

The Remote tab has three sets of buttons. Pick one with the strip at the top; the phone remembers the choice.
Every set keeps the Mac's volume and mute keys, and the trackpad stays in use above the buttons.

| Set | For | Buttons |
| --- | --- | --- |
| Media | Most apps | Previous, play/pause, next, seek with the arrow keys, Space, Esc, Full screen (Ctrl Cmd F), Back, Mission Control, Switch app, Spotlight |
| Stremio | The Stremio 5 player | Seek, play/pause, Full screen, subtitles on/off, subtitles menu, audio menu, info, next episode, Exit, Back, Search, Open Stremio |
| Slides | Keynote, PowerPoint, Google Slides | Previous and Next slide, Start, End show, Black screen, Switch app, Mission Control |

- **Stremio** presses Stremio's own shortcuts (F for full screen, Space, C, S, A, I, Shift N, Esc, Backspace, 0).
  They are listed in Stremio under Settings > Shortcuts. Stremio ignores them while its search box has the cursor.
  Open Stremio starts the app, or brings it to the front if it is already open.
- **Slides:** Start Keynote presses Option Cmd P. Start PowerPoint presses Cmd Shift Return, which also starts
  Google Slides from the first slide. Previous and Next are the arrow keys, and Black screen is B.

To add a set of your own, copy one of the `<div class="set">` blocks in `server/public/index.html`,
give it a button in the `#modes` strip, and add its name to `MODES` in the script.
A button that opens an app needs `data-app` on the button and the app's name in `APPS` in `server/server.js`;
the server opens only the apps on that list.

## Menu bar

| Item | What it does |
| --- | --- |
| Status line | On, phone connected, or what's wrong ("Restarting…" means the server stopped and is being started again) |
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

After a change to the phone page, close Couch Remote on the phone (swipe it away in the app switcher)
and open it again. A page that is already open reconnects to the rebuilt app but keeps running the old code.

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
The touch test uses simulated fingers, so it catches broken logic but says nothing about how the
pointer feels. Try changes to pointer or scroll feel on a real phone before keeping them, and prefer
a setting on the phone (like Pointer acceleration) whose starting value leaves things as they were.

## Pointer timing in the log

Every 300 pointer moves, one line like this goes into the server log:

    pointer timing: finger reported every 16.7 ms (95% within 17); moves sent every 16.9 ms (95% within 17);
    arrived every 16.4 ms (95% within 20, longest 49, 1% over 25); 300 moves

| Part | Meaning | Healthy |
| --- | --- | --- |
| finger reported | how often the phone told the page where your finger was | about 16.7 ms (60 times a second) |
| moves sent | how often the page sent pointer moves | the same as "finger reported" |
| arrived | how evenly the moves reached the Mac over Wi-Fi | average near 17 ms, a few percent over 25 |

An iPhone reports touches to a web page about 60 times a second, so that is the most often the pointer
can be updated. A high "over 25" figure or long "longest" gaps point at the Wi-Fi, not at the app.

## Troubleshooting

- **Build failed:** the compiler messages are in `build/build.log`.
- **Pointer doesn't move:** check Accessibility is on for Couch Remote. If it is, turn it off and on, then quit and reopen the app.
- **Pointer or scrolling feels off:** the phone's Settings tab has Pointer speed, Pointer acceleration,
  Scroll speed and a switch for pinch and three-finger swipes.
- **Phone shows "Not connected. Retrying…":** it keeps trying by itself. Check the app is open on the Mac and both are on the same Wi-Fi.
- **Menu says "Server keeps stopping. Trying again…":** the app keeps restarting it, less often each time. The reason is in the server log.
- **macOS asks about the local network or incoming connections:** choose Allow, otherwise the phone can't reach the Mac.
- **Phone can't load the page:** is the app open (icon in the menu bar)? Same Wi-Fi? Try the numbered address from Connect a Phone.
- **"Port 8766 is in use":** the app is already running, or something else has the port.
- **Server log:** `~/Library/Application Support/Couch Remote/server.log`. It is kept across restarts;
  past about 1 MB it is renamed `server.log.old` and a new one is started.

## License

MIT. See [LICENSE](LICENSE).
