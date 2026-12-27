// Couch Remote: menu bar app.
//
// Opening the app starts the bundled Node server (Resources/server/server.js).
// The server sends one JSON object per line on its stdout:
//   - phone input (move, scroll, click, keys, media), which this app turns into macOS events
//   - status / pairing messages, which drive the menu and the "Allow this phone?" prompt
// This app answers on the server's stdin. Quitting the app stops the server.
//
// Gestures, the phone page and connection rules all live in server/. Build.command signs
// the app with a certificate kept on this Mac, so rebuilding this file does not make
// macOS ask for Accessibility permission again.

import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import Foundation
import IOKit.pwr_mgt
import ServiceManagement

// MARK: - Posting mouse, keyboard and media events

final class Remote {
    let src = CGEventSource(stateID: .hidSystemState)
    var buttonsDown = Set<Int>()            // 0 = left, 1 = right
    var lastDownTime = [Int: TimeInterval]()
    var lastDownPos = [Int: CGPoint]()
    var clickCount = [Int: Int64]()
    var remX = 0.0, remY = 0.0              // sub-pixel pointer remainder
    var sremX = 0.0, sremY = 0.0            // sub-pixel scroll remainder
    var activityID: IOPMAssertionID = 0
    var lastActivity: TimeInterval = -10

    /// Tells macOS that someone is using the Mac. Events made by an app don't reliably count
    /// as that, so this is what lets the phone wake a sleeping display and hold off the screen saver.
    func noteActivity() {
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastActivity < 2 { return }
        lastActivity = now
        _ = IOPMAssertionDeclareUserActivity("Couch Remote input" as CFString,
                                             kIOPMUserActiveLocal, &activityID)
    }

    func cursor() -> CGPoint {
        return CGEvent(source: nil)?.location ?? CGPoint.zero
    }

    func desktopBounds() -> CGRect {
        var count: UInt32 = 0
        _ = CGGetActiveDisplayList(0, nil, &count)
        if count == 0 { return CGRect(x: 0, y: 0, width: 1920, height: 1080) }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        _ = CGGetActiveDisplayList(count, &ids, &count)
        var rect = CGRect.null
        for id in ids { rect = rect.union(CGDisplayBounds(id)) }
        return rect.isNull ? CGRect(x: 0, y: 0, width: 1920, height: 1080) : rect
    }

    func move(dx: Double, dy: Double) {
        remX += dx
        remY += dy
        let ix = remX.rounded(.towardZero)
        let iy = remY.rounded(.towardZero)
        if ix == 0 && iy == 0 { return }
        remX -= ix
        remY -= iy

        let cur = cursor()
        let b = desktopBounds()
        let x = min(max(Double(cur.x) + ix, Double(b.minX)), Double(b.maxX) - 1)
        let y = min(max(Double(cur.y) + iy, Double(b.minY)), Double(b.maxY) - 1)
        let point = CGPoint(x: x, y: y)

        var type = CGEventType.mouseMoved
        var button = CGMouseButton.left
        if buttonsDown.contains(0) {
            type = .leftMouseDragged
        } else if buttonsDown.contains(1) {
            type = .rightMouseDragged
            button = .right
        }
        guard let e = CGEvent(mouseEventSource: src, mouseType: type,
                              mouseCursorPosition: point, mouseButton: button) else { return }
        e.setIntegerValueField(.mouseEventDeltaX, value: Int64(ix))
        e.setIntegerValueField(.mouseEventDeltaY, value: Int64(iy))
        e.post(tap: .cghidEventTap)
    }

    func button(_ b: Int, down: Bool, single: Bool) {
        let cur = cursor()
        if down {
            let now = ProcessInfo.processInfo.systemUptime
            var count: Int64 = 1
            if !single, let t = lastDownTime[b], let p = lastDownPos[b],
               now - t < 0.45, abs(p.x - cur.x) < 8, abs(p.y - cur.y) < 8 {
                count = min((clickCount[b] ?? 1) + 1, 3)
            }
            clickCount[b] = count
            lastDownTime[b] = now
            lastDownPos[b] = cur
            buttonsDown.insert(b)
        } else {
            if !buttonsDown.contains(b) { return }
            buttonsDown.remove(b)
        }
        let type: CGEventType
        if b == 1 {
            type = down ? .rightMouseDown : .rightMouseUp
        } else {
            type = down ? .leftMouseDown : .leftMouseUp
        }
        let mb: CGMouseButton = (b == 1) ? .right : .left
        guard let e = CGEvent(mouseEventSource: src, mouseType: type,
                              mouseCursorPosition: cur, mouseButton: mb) else { return }
        e.setIntegerValueField(.mouseEventClickState, value: clickCount[b] ?? 1)
        e.post(tap: .cghidEventTap)
    }

    func click(_ b: Int) {
        button(b, down: true, single: false)
        usleep(12_000)
        button(b, down: false, single: false)
    }

    func scroll(dx: Double, dy: Double) {
        sremX += dx
        sremY += dy
        let ix = sremX.rounded(.towardZero)
        let iy = sremY.rounded(.towardZero)
        if ix == 0 && iy == 0 { return }
        sremX -= ix
        sremY -= iy
        let wy = Int32(max(-4000, min(4000, iy)))
        let wx = Int32(max(-4000, min(4000, ix)))
        let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 2,
                        wheel1: wy, wheel2: wx, wheel3: 0)
        e?.post(tap: .cghidEventTap)
    }

    func applyMods(_ e: CGEvent, _ mods: CGEventFlags) {
        var flags = e.flags
        flags.remove(.maskCommand)
        flags.remove(.maskAlternate)
        flags.remove(.maskControl)
        flags.remove(.maskShift)
        flags.formUnion(mods)
        e.flags = flags
    }

    func key(code: Int, mods: [String]) {
        var flags = CGEventFlags()
        for m in mods {
            switch m {
            case "cmd": flags.insert(.maskCommand)
            case "opt": flags.insert(.maskAlternate)
            case "ctrl": flags.insert(.maskControl)
            case "shift": flags.insert(.maskShift)
            case "fn": flags.insert(.maskSecondaryFn)
            default: break
            }
        }
        for down in [true, false] {
            guard let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code),
                                  keyDown: down) else { continue }
            applyMods(e, flags)
            e.post(tap: .cghidEventTap)
            usleep(1_500)
        }
    }

    func typeText(_ text: String) {
        for ch in text {
            if ch == "\n" || ch == "\r" { key(code: 36, mods: []); continue }
            if ch == "\t" { key(code: 48, mods: []); continue }
            let units = Array(String(ch).utf16)
            for down in [true, false] {
                guard let e = CGEvent(keyboardEventSource: src, virtualKey: 0,
                                      keyDown: down) else { continue }
                applyMods(e, CGEventFlags())
                e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                e.post(tap: .cghidEventTap)
            }
            usleep(2_000)
        }
    }

    // Media keys travel as "system defined" events (subtype 8).
    func media(_ name: String) {
        let codes: [String: Int] = [
            "volup": 0, "voldown": 1, "mute": 7,
            "play": 16, "next": 17, "prev": 18
        ]
        guard let code = codes[name] else { return }
        for down in [true, false] {
            let state = down ? 0xA : 0xB
            let flags = NSEvent.ModifierFlags(rawValue: UInt(state << 8))
            let data1 = (code << 16) | (state << 8)
            let ev = NSEvent.otherEvent(with: .systemDefined, location: NSPoint.zero,
                                        modifierFlags: flags, timestamp: 0, windowNumber: 0,
                                        context: nil, subtype: 8, data1: data1, data2: -1)
            ev?.cgEvent?.post(tap: .cghidEventTap)
            usleep(1_500)
        }
    }

    func releaseAll() {
        for b in Array(buttonsDown) { button(b, down: false, single: false) }
    }

    /// Returns true when the message was phone input and has been handled.
    func handle(_ obj: [String: Any]) -> Bool {
        guard let t = obj["t"] as? String else { return false }
        let dx = (obj["dx"] as? NSNumber)?.doubleValue ?? 0
        let dy = (obj["dy"] as? NSNumber)?.doubleValue ?? 0
        let b = (obj["b"] as? NSNumber)?.intValue ?? 0
        switch t {
        case "m": move(dx: dx, dy: dy)
        case "s": scroll(dx: dx, dy: dy)
        case "d": button(b, down: true, single: (obj["single"] as? Bool) ?? false)
        case "u": button(b, down: false, single: false)
        case "c": click(b)
        case "k":
            let code = (obj["code"] as? NSNumber)?.intValue ?? -1
            if code >= 0 && code < 256 {
                key(code: code, mods: (obj["mods"] as? [String]) ?? [])
            }
        case "x": typeText((obj["s"] as? String) ?? "")
        case "media": media((obj["name"] as? String) ?? "")
        case "release": releaseAll()
        default: return false
        }
        if t != "release" { noteActivity() }
        return true
    }
}

// MARK: - Reading the server's output

final class Bridge {
    let remote = Remote()
    let queue = DispatchQueue(label: "couchremote.input")
    var buffer = Data()
    /// Called on the main thread for every message that is not phone input.
    var onMessage: (([String: Any]) -> Void)?

    func attach(_ handle: FileHandle) {
        handle.readabilityHandler = { [weak self] h in
            let data = h.availableData
            if data.isEmpty {
                h.readabilityHandler = nil
                return
            }
            self?.queue.async { self?.consume(data) }
        }
    }

    func reset() {
        queue.async {
            self.buffer = Data()
            self.remote.releaseAll()
        }
    }

    func consume(_ data: Data) {
        buffer.append(data)
        if buffer.count > 1_000_000 { buffer = Data(); return }
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = Data(buffer[buffer.startIndex..<newline])
            buffer = Data(buffer[buffer.index(after: newline)...])
            if line.isEmpty { continue }
            guard let parsed = try? JSONSerialization.jsonObject(with: line),
                  let obj = parsed as? [String: Any] else { continue }
            if remote.handle(obj) { continue }
            let callback = onMessage
            DispatchQueue.main.async { callback?(obj) }
        }
    }
}

// MARK: - Menu bar, prompts and server lifecycle

final class Controller: NSObject {
    let bridge = Bridge()
    let menu = NSMenu()
    let statusLine = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    let addressLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let loginItem = NSMenuItem(title: "Open at Login", action: nil, keyEquivalent: "")
    var statusItem: NSStatusItem?
    var timer: Timer?

    var process: Process?
    var outPipe: Pipe?
    var toServer: FileHandle?
    var restarts = 0
    var serverStartedAt: TimeInterval = 0
    var quitting = false
    var fatal = false

    var address = ""
    var numericAddress = ""
    var clients = 0
    var devices = 0
    var lastAx: Bool?
    var problem: String?
    var offeredConnect = false
    var connectWindow: NSWindow?

    // MARK: setup

    func start() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            if let image = NSImage(systemSymbolName: "cursorarrow.rays",
                                   accessibilityDescription: "Couch Remote") {
                image.isTemplate = true
                button.image = image
            } else {
                button.title = "Remote"
            }
        }
        buildMenu()
        item.menu = menu
        statusItem = item

        bridge.onMessage = { [weak self] obj in self?.handle(obj) }
        NotificationCenter.default.addObserver(self, selector: #selector(willTerminate(_:)),
                                               name: NSApplication.willTerminateNotification,
                                               object: nil)

        // Ask macOS for permission to control the pointer and keyboard (shows the system prompt once).
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)

        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            self?.checkAccess()
        }
        startServer()
        refresh()
    }

    func buildMenu() {
        menu.autoenablesItems = false
        statusLine.isEnabled = false
        addressLine.isEnabled = false
        addressLine.isHidden = true
        menu.addItem(statusLine)
        menu.addItem(addressLine)
        menu.addItem(NSMenuItem.separator())
        addItem("Connect a Phone…", #selector(showConnect(_:)))
        addItem("Copy Phone Address", #selector(copyAddress(_:)))
        addItem("Open Accessibility Settings…", #selector(openAccessibility(_:)))
        if #available(macOS 13.0, *) {
            loginItem.target = self
            loginItem.action = #selector(toggleLogin(_:))
            menu.addItem(loginItem)
            menu.delegate = self
            updateLoginItem()
        }
        menu.addItem(NSMenuItem.separator())
        addItem("Forget All Phones…", #selector(forgetPhones(_:)))
        menu.addItem(NSMenuItem.separator())
        addItem("Quit Couch Remote", #selector(quit(_:)), key: "q")
    }

    func addItem(_ title: String, _ action: Selector, key: String = "") {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        menu.addItem(item)
    }

    func refresh() {
        var text = "Starting…"
        if let p = problem {
            text = p
        } else if lastAx == false {
            text = "Needs Accessibility permission"
        } else if clients == 1 {
            text = "On · phone connected"
        } else if clients > 1 {
            text = "On · \(clients) phones connected"
        } else if !address.isEmpty {
            text = "On · waiting for your phone"
        }
        statusLine.title = text
        addressLine.title = address
        addressLine.isHidden = address.isEmpty
    }

    // MARK: server process

    func dataDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
        let dir = base.appendingPathComponent("Couch Remote")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// The server's log, opened for adding to. It is kept across restarts so a crash leaves
    /// its reason behind, and started afresh (previous one kept as .old) past about 1 MB.
    func openLog(in dir: URL) -> FileHandle? {
        let fm = FileManager.default
        let path = dir.appendingPathComponent("server.log").path
        let size = ((try? fm.attributesOfItem(atPath: path))?[.size] as? NSNumber)?.intValue ?? 0
        if size > 1_000_000 {
            try? fm.removeItem(atPath: path + ".old")
            try? fm.moveItem(atPath: path, toPath: path + ".old")
        }
        if !fm.fileExists(atPath: path) { fm.createFile(atPath: path, contents: nil) }
        guard let handle = FileHandle(forWritingAtPath: path) else { return nil }
        _ = try? handle.seekToEnd()
        return handle
    }

    func findNode() -> String? {
        let fm = FileManager.default
        var candidates = [String]()
        if let res = Bundle.main.resourceURL,
           let saved = try? String(contentsOf: res.appendingPathComponent("node-path"), encoding: .utf8) {
            candidates.append(saved.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        candidates.append("/opt/homebrew/bin/node")
        candidates.append("/usr/local/bin/node")
        let nvm = NSHomeDirectory() + "/.nvm/versions/node"
        if let versions = try? fm.contentsOfDirectory(atPath: nvm) {
            for v in versions.sorted().reversed() { candidates.append(nvm + "/" + v + "/bin/node") }
        }
        for path in candidates where !path.isEmpty && fm.isExecutableFile(atPath: path) {
            return path
        }
        return nil
    }

    func startServer() {
        guard let resources = Bundle.main.resourceURL else {
            problem = "App is damaged. Run Build again."
            refresh()
            return
        }
        let serverDir = resources.appendingPathComponent("server")
        let script = serverDir.appendingPathComponent("server.js")
        guard FileManager.default.fileExists(atPath: script.path) else {
            problem = "Server files missing. Run Build again."
            refresh()
            return
        }
        guard let node = findNode() else {
            problem = "Node.js not found. Run Build again."
            refresh()
            return
        }

        let dataDir = dataDirectory()
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [script.path]
        p.currentDirectoryURL = serverDir
        var env = ProcessInfo.processInfo.environment
        env["COUCH_DATA_DIR"] = dataDir.path
        p.environment = env

        let input = Pipe()
        let output = Pipe()
        p.standardInput = input
        p.standardOutput = output
        let logHandle = openLog(in: dataDir)
        if let logHandle = logHandle { p.standardError = logHandle }
        defer { try? logHandle?.close() }      // the server keeps its own copy once started
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async { self?.serverExited() }
        }
        bridge.attach(output.fileHandleForReading)

        do {
            try p.run()
        } catch {
            problem = "Could not start the server."
            refresh()
            return
        }
        process = p
        outPipe = output
        toServer = input.fileHandleForWriting
        serverStartedAt = ProcessInfo.processInfo.systemUptime
        send(["t": "ax", "ax": AXIsProcessTrusted()])
    }

    func serverExited() {
        process = nil
        toServer = nil
        outPipe = nil
        clients = 0
        bridge.reset()
        if quitting { return }
        if fatal {
            refresh()
            return
        }
        // Start it again: quickly at first, then less often if it keeps stopping (1, 2, 4 … 30 s).
        // A server that ran fine for a minute gets a clean slate.
        if ProcessInfo.processInfo.systemUptime - serverStartedAt > 60 { restarts = 0 }
        restarts += 1
        let delay = min(30.0, pow(2.0, Double(restarts - 1)))
        problem = restarts > 3 ? "Server keeps stopping. Trying again…" : "Restarting…"
        refresh()
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let me = self, !me.quitting, me.process == nil else { return }
            me.startServer()
        }
    }

    func send(_ obj: [String: Any]) {
        guard let handle = toServer,
              var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        data.append(0x0A)
        do {
            try handle.write(contentsOf: data)
        } catch {
            // The server has gone away; serverExited() deals with it.
        }
    }

    func checkAccess() {
        let ax = AXIsProcessTrusted()
        if lastAx == ax { return }
        lastAx = ax
        send(["t": "ax", "ax": ax])
        refresh()
    }

    // MARK: messages from the server

    func handle(_ obj: [String: Any]) {
        guard let t = obj["t"] as? String else { return }
        switch t {
        case "status":
            let port = (obj["port"] as? NSNumber)?.intValue ?? 8766
            let name = (obj["name"] as? String) ?? "localhost"
            address = "http://\(name):\(port)"
            if let first = (obj["addrs"] as? [String])?.first {
                numericAddress = "http://\(first):\(port)"
            } else {
                numericAddress = ""
            }
            clients = (obj["clients"] as? NSNumber)?.intValue ?? 0
            devices = (obj["devices"] as? NSNumber)?.intValue ?? 0
            problem = nil
            refresh()
            if clients > 0 { connectWindow?.orderOut(nil) }
            if devices == 0 && !offeredConnect {
                offeredConnect = true
                showConnect(nil)
            }
        case "pair":
            askToAllow(obj)
        case "error":
            fatal = true
            problem = (obj["message"] as? String) ?? "Server problem"
            refresh()
        default:
            break
        }
    }

    func askToAllow(_ obj: [String: Any]) {
        guard let id = obj["id"] as? String else { return }
        let name = (obj["name"] as? String) ?? "A device"
        let ip = (obj["ip"] as? String) ?? "unknown address"
        let code = (obj["code"] as? String) ?? ""

        connectWindow?.orderOut(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Allow this phone to control your Mac?"
        alert.informativeText = "\(name) at \(ip) wants to connect.\n\nCode on its screen: \(code)\n\nOnly allow it if that code matches. You won't be asked again for this phone."
        alert.addButton(withTitle: "Allow")
        alert.addButton(withTitle: "Don't Allow")
        // No default button: a stray Return or Space can't answer this by accident.
        for button in alert.buttons { button.keyEquivalent = "" }
        let allow = alert.runModal() == .alertFirstButtonReturn
        send(["t": "pair-result", "id": id, "allow": allow])
    }

    // MARK: menu actions

    func qrImage(_ text: String, side: CGFloat) -> NSImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator"),
              let data = text.data(using: .utf8) else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let rep = NSCIImageRep(ciImage: output)
        return NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            NSColor.white.setFill()
            NSBezierPath(rect: rect).fill()
            NSGraphicsContext.current?.imageInterpolation = NSImageInterpolation.none
            let pad = side * 0.07
            _ = rep.draw(in: rect.insetBy(dx: pad, dy: pad))
            return true
        }
    }

    @objc func showConnect(_ sender: Any?) {
        if address.isEmpty { return }
        connectWindow?.orderOut(nil)

        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.edgeInsets = NSEdgeInsets(top: 22, left: 24, bottom: 22, right: 24)

        let title = NSTextField(labelWithString: "Scan with your phone's camera")
        title.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
        stack.addArrangedSubview(title)

        if let image = qrImage(address, side: 220) {
            let view = NSImageView()
            view.image = image
            view.translatesAutoresizingMaskIntoConstraints = false
            view.widthAnchor.constraint(equalToConstant: 220).isActive = true
            view.heightAnchor.constraint(equalToConstant: 220).isActive = true
            stack.addArrangedSubview(view)
        }

        let link = NSTextField(labelWithString: address)
        link.isSelectable = true
        link.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        stack.addArrangedSubview(link)

        var helpText = "Your phone has to be on the same Wi-Fi as this Mac. Once the page opens, tap Share, then Add to Home Screen."
        if !numericAddress.isEmpty {
            helpText += "\n\nIf that address won't load, try \(numericAddress)"
        }
        let help = NSTextField(wrappingLabelWithString: helpText)
        help.alignment = .center
        help.textColor = NSColor.secondaryLabelColor
        help.font = NSFont.systemFont(ofSize: 12)
        help.isSelectable = true
        help.preferredMaxLayoutWidth = 300
        help.translatesAutoresizingMaskIntoConstraints = false
        help.widthAnchor.constraint(equalToConstant: 300).isActive = true
        stack.addArrangedSubview(help)

        let window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 348, height: 420),
                             styleMask: [.titled, .closable],
                             backing: .buffered, defer: false)
        window.title = "Connect a Phone"
        window.isReleasedWhenClosed = false
        window.level = .floating
        window.contentView = stack
        window.setContentSize(stack.fittingSize)
        window.center()
        connectWindow = window

        NSApplication.shared.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    @objc func copyAddress(_ sender: Any?) {
        if address.isEmpty { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(address, forType: .string)
    }

    @objc func openAccessibility(_ sender: Any?) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    // Open at Login: macOS keeps the setting (System Settings > General > Login Items shows it too).
    func updateLoginItem() {
        if #available(macOS 13.0, *) {
            loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
        }
    }

    @objc func toggleLogin(_ sender: Any?) {
        guard #available(macOS 13.0, *) else { return }
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled {
                try service.unregister()
            } else {
                try service.register()
            }
        } catch {
            NSApplication.shared.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "Couldn't change Open at Login"
            alert.informativeText = "You can add or remove Couch Remote yourself under System Settings > General > Login Items.\n\n\(error.localizedDescription)"
            alert.runModal()
        }
        updateLoginItem()
    }

    @objc func forgetPhones(_ sender: Any?) {
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Forget all phones?"
        alert.informativeText = "Every phone will have to be allowed again before it can control this Mac."
        alert.addButton(withTitle: "Forget")
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn {
            send(["t": "forget"])
        }
    }

    @objc func quit(_ sender: Any?) {
        NSApplication.shared.terminate(nil)
    }

    @objc func willTerminate(_ note: Notification) {
        quitting = true
        bridge.remote.releaseAll()
        process?.terminate()
    }
}

extension Controller: NSMenuDelegate {
    func menuNeedsUpdate(_ menu: NSMenu) {
        updateLoginItem()      // it may have been changed in System Settings
    }
}

// MARK: - Launch

signal(SIGPIPE, SIG_IGN)   // a stopped server must not take the app down with it

let application = NSApplication.shared
application.setActivationPolicy(.accessory)   // menu bar only, no Dock icon
let controller = Controller()
DispatchQueue.main.async { controller.start() }
application.run()
