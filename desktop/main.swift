import AppKit
import Foundation
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var serverProcess: Process?
    private var serverPort: Int?
    private var downloadDestinations: [ObjectIdentifier: URL] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupWindow()
        startBackendAndLoad()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            window.makeKeyAndOrderFront(nil)
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopBackend()
    }

    // MARK: - Menu Bar (enables Cmd+C/V/X/A/Z/R/Q)

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // App menu
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于刷题宝", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "隐藏刷题宝", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出刷题宝", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        // Edit menu
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        // View menu
        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(withTitle: "重新加载", action: #selector(reloadPage), keyEquivalent: "r")
        viewMenu.addItem(withTitle: "打开数据目录", action: #selector(openDataFolder), keyEquivalent: "")
        viewMenu.addItem(NSMenuItem.separator())
        let fsItem = NSMenuItem(title: "进入全屏幕", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fsItem.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(fsItem)
        viewMenuItem.submenu = viewMenu

        // Window menu
        let windowMenuItem = NSMenuItem()
        mainMenu.addItem(windowMenuItem)
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenuItem.submenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func showAbout() {
        let alert = NSAlert()
        alert.messageText = "刷题宝"
        alert.informativeText = "专业简洁的独立桌面刷题软件\n支持软考、公考、法考等专业题库，支持本地导入与联网检索。\n\n数据保存位置：~/Library/Application Support/刷题宝"
        alert.alertStyle = .informational
        alert.runModal()
    }

    @objc private func reloadPage() {
        webView.reload()
    }

    @objc private func openDataFolder() {
        let dir = appSupportDataDir()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(dir)
    }

    // MARK: - Window & WebView

    private func setupWindow() {
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 820)
        let width = min(1240, max(960, screenFrame.width * 0.82))
        let height = min(840, max(660, screenFrame.height * 0.84))
        let frame = NSRect(
            x: screenFrame.midX - width / 2,
            y: screenFrame.midY - height / 2,
            width: width,
            height: height
        )

        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "刷题宝"
        window.minSize = NSSize(width: 820, height: 580)
        window.isReleasedWhenClosed = false

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self

        let loadingHtml = """
        <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin:0; height:100vh; display:flex; flex-direction:column; align-items:center; justify-content:center;
               font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; background:#f6f8fb; color:#0f172a; }
        .logo { width:56px; height:56px; border-radius:14px; background:#2563eb; color:#fff; font-size:28px; font-weight:700;
                display:flex; align-items:center; justify-content:center; margin-bottom:14px; box-shadow:0 8px 20px rgba(37,99,235,.22); }
        .msg { font-size:15px; color:#64748b; }
        </style></head><body><div class="logo">刷</div><div class="msg">正在启动刷题宝...</div></body></html>
        """
        webView.loadHTMLString(loadingHtml, baseURL: nil)

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: - Embedded Server Management

    private func appSupportDataDir() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return base.appendingPathComponent("刷题宝", isDirectory: true)
    }

    private func locateNodeBinary() -> String? {
        let candidates = [
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/bin/node"
        ]
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            return path
        }
        // Fallback via /usr/bin/env
        let whichProc = Process()
        whichProc.executableURL = URL(fileURLWithPath: "/usr/bin/which")
        whichProc.arguments = ["node"]
        let pipe = Pipe()
        whichProc.standardOutput = pipe
        try? whichProc.run()
        whichProc.waitUntilExit()
        let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return out.isEmpty ? nil : out
    }

    private func startBackendAndLoad() {
        guard let resourceURL = Bundle.main.resourceURL else {
            showStartupError("未找到应用资源目录。")
            return
        }
        let serverScript = resourceURL.appendingPathComponent("app/server.js")
        guard FileManager.default.fileExists(atPath: serverScript.path) else {
            showStartupError("未找到内置服务脚本：\(serverScript.path)")
            return
        }
        guard let nodePath = locateNodeBinary() else {
            showStartupError("未检测到 Node.js 运行环境。请先安装 Node.js (https://nodejs.org) 后重新打开刷题宝。")
            return
        }

        let userDataDir = appSupportDataDir()
        try? FileManager.default.createDirectory(at: userDataDir, withIntermediateDirectories: true)

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [serverScript.path]
        proc.currentDirectoryURL = resourceURL.appendingPathComponent("app")

        var env = ProcessInfo.processInfo.environment
        env["PORT"] = "0"
        env["HOST"] = "127.0.0.1"
        env["PUBLIC_DIR"] = resourceURL.appendingPathComponent("app/public").path
        env["SEED_DATA_DIR"] = resourceURL.appendingPathComponent("app/data").path
        env["DATA_DIR"] = userDataDir.path
        proc.environment = env

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        proc.standardOutput = stdoutPipe
        proc.standardError = stderrPipe

        var loaded = false
        stdoutPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            if !loaded, let range = text.range(of: "SHUATIBAO_READY_PORT=") {
                let tail = text[range.upperBound...]
                let digits = tail.prefix { $0.isNumber }
                if let port = Int(digits) {
                    loaded = true
                    DispatchQueue.main.async {
                        self?.serverPort = port
                        if let url = URL(string: "http://127.0.0.1:\(port)/") {
                            self?.webView.load(URLRequest(url: url))
                        }
                    }
                }
            }
        }

        proc.terminationHandler = { [weak self] p in
            if !loaded && p.terminationStatus != 0 {
                let errData = stderrPipe.fileHandleForReading.readDataToEndOfFile()
                let errText = String(data: errData, encoding: .utf8) ?? "未知错误"
                DispatchQueue.main.async {
                    self?.showStartupError("内置服务启动失败：\(errText)")
                }
            }
        }

        do {
            try proc.run()
            serverProcess = proc
        } catch {
            showStartupError("无法启动内置服务：\(error.localizedDescription)")
        }
    }

    private func stopBackend() {
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
        serverProcess = nil
    }

    private func showStartupError(_ message: String) {
        let escaped = message
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin:0; height:100vh; display:flex; align-items:center; justify-content:center; padding:32px;
               font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; background:#f6f8fb; color:#0f172a; }
        .box { max-width:520px; background:#fff; border:1px solid #e2e8f0; border-radius:14px; padding:26px; }
        h2 { margin:0 0 10px; font-size:18px; color:#dc2626; }
        p { margin:0; line-height:1.65; font-size:14px; color:#475569; white-space:pre-wrap; }
        </style></head><body><div class="box"><h2>启动遇到问题</h2><p>\(escaped)</p></div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    // MARK: - WKUIDelegate (alert, confirm, file upload, target=_blank)

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "提示"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "确认操作"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { response in
            completionHandler(response == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    // MARK: - WKNavigationDelegate & WKDownloadDelegate (export / template download)

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        if let url = navigationAction.request.url,
           let host = url.host,
           host != "127.0.0.1" && host != "localhost" && (url.scheme == "http" || url.scheme == "https") {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { [weak self] result in
            if result == .OK, let url = panel.url {
                try? FileManager.default.removeItem(at: url)
                self?.downloadDestinations[ObjectIdentifier(download)] = url
                completionHandler(url)
            } else {
                completionHandler(nil)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        downloadDestinations.removeValue(forKey: ObjectIdentifier(download))
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
