import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test.skipIf(process.platform !== "darwin")("real AppKit detail window constructs and lays out empty and populated inboxes", () => {
  // Exercise the actual window factory without showing UI, reading a real inbox or starting IPC.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-hud-window-"));
  const source = fs.readFileSync(path.resolve(import.meta.dir, "../mac-hud/main.swift"), "utf8");
  const production = source.slice(0, source.indexOf("// MARK: - Entry Point"));
  const fixture = String.raw`
extension OmsMacHudAppDelegate {
    func verifyWindowConstruction() {
        setupMainMenu()
        let editKeys = Set((NSApp.mainMenu?.items.flatMap { $0.submenu?.items ?? [] } ?? []).map { $0.keyEquivalent })
        for requiredKey in ["c", "v", "x", "a", "z", "w", "r", "q", ",", "h", "1", "2", "3", "4", "5", "6"] {
            precondition(editKeys.contains(requiredKey), "Missing macOS menu shortcut Cmd+\(requiredKey)")
        }
        guard let dockMenu = applicationDockMenu(NSApp) else { fatalError("Missing Dock menu") }
        let dockActions = Set(dockMenu.items.compactMap { $0.action })
        precondition(dockActions.contains(#selector(openWorkbenchOverviewFromMenu)), "Missing workbench entry in Dock menu")
        precondition(dockActions.contains(#selector(openWorkbenchCalendarFromMenu)), "Missing calendar entry in Dock menu")
        precondition(dockActions.contains(#selector(openWorkbenchSecretsFromMenu)), "Missing secrets entry in Dock menu")
        precondition(dockActions.contains(#selector(openWorkbenchInboxFromMenu)), "Missing inbox entry in Dock menu")
        precondition(!dockActions.contains(#selector(quitApplicationFromMenu)), "Dock menu should rely on native macOS Quit item")
        unreadItemIds = ["u1", "u2"]
        updateDockBadge()
        precondition(NSApp.dockTile.badgeLabel == "2", "Dock badge did not reflect unread count")
        unreadItemIds = Set((0..<120).map { "u-\($0)" })
        updateDockBadge()
        precondition(NSApp.dockTile.badgeLabel == "99+", "Dock badge did not cap at 99+")
        unreadItemIds.removeAll()
        updateDockBadge()
        precondition(NSApp.dockTile.badgeLabel == nil || NSApp.dockTile.badgeLabel == "", "Dock badge did not clear")
        precondition(applicationShouldHandleReopen(NSApp, hasVisibleWindows: false) == true)
        buildDetailPanelWindow()
        guard let panel = detailPanel else { fatalError("No detail panel") }
        precondition(panel.canBecomeKey && panel.canBecomeMain)
        precondition(!panel.isVisible)
        precondition(panel.collectionBehavior.contains(.fullScreenAuxiliary))
        selectDetailTab(1)
        precondition(mirrorWebView == nil, "Missing URL must not load WebKit or connect")
        precondition(inboxContent?.isHidden == true && mirrorContent?.isHidden == false)
        for invalid in ["http://example.com:19527/mirror?hud=1", "file:///tmp/mirror", "http://127.0.0.1:19527/inbox?hud=1", "http://user@127.0.0.1:19527/mirror?hud=1", "http://127.0.0.1:0/mirror?hud=1"] {
            statusSnapshot.mirrorUrl = invalid
            precondition(validatedMirrorURL() == nil)
        }
        statusSnapshot.mirrorUrl = "http://127.0.0.1:23671/mirror?hud=1"
        precondition(validatedMirrorURL()?.port == 23671)
        statusSnapshot.mirrorUrl = nil
        for invalidDash in ["http://example.com:19527/dashboard", "file:///tmp/dashboard", "http://127.0.0.1:19527/other", "http://user@127.0.0.1:19527/dashboard"] {
            statusSnapshot.dashboardUrl = invalidDash
            precondition(validatedDashboardURL() == nil)
        }
        statusSnapshot.dashboardUrl = "http://127.0.0.1:23671/dashboard"
        precondition(validatedDashboardURL()?.port == 23671)
        buildWorkbenchWindow()
        guard let wbWin = workbenchWindow else { fatalError("No workbench window") }
        precondition(wbWin.titlebarAppearsTransparent && wbWin.minSize.width == 920 && wbWin.minSize.height == 620)
        precondition(windowShouldClose(wbWin) == false)
        let wbSize = NSSize(width: 1180, height: 780)
        precondition(!isNativeWorkbenchTitlebarDragPoint(NSPoint(x: 24, y: 762), windowSize: wbSize), "Traffic lights must not be intercepted")
        precondition(isNativeWorkbenchTitlebarDragPoint(NSPoint(x: 140, y: 762), windowSize: wbSize), "Sidebar titlebar strip must be draggable")
        precondition(isNativeWorkbenchTitlebarDragPoint(NSPoint(x: 600, y: 774), windowSize: wbSize), "Top window edge strip must be draggable")
        precondition(!isNativeWorkbenchTitlebarDragPoint(NSPoint(x: 1100, y: 752), windowSize: wbSize), "Topbar right buttons must remain clickable")
        statusSnapshot.dashboardUrl = nil
        selectDetailTab(0)
        precondition(inboxContent?.isHidden == false)
        rebuildSidebarAndInspector()
        precondition(sidebarStack?.arrangedSubviews.count == 1, "Missing empty inbox state")
        for count in [1, 25, 30] {
            items = (0..<count).map { i in
                HudInboxItem(itemId: "fixture-\(i)", receivedAt: "2026-11-15T00:00:00Z",
                    createdAtMs: Double(i), intentTag: "default_inbox", title: "Fixture \(i)",
                    textContent: "Synthetic inbox content", voiceTranscript: nil, sourceApp: nil,
                    otpCode: nil, otpSender: nil, processed: false, files: [])
            }
            rebuildSidebarAndInspector()
            panel.contentView?.layoutSubtreeIfNeeded()
            precondition(sidebarStack?.arrangedSubviews.count == min(count, 25))
            precondition(selectedItemId == "fixture-0")
            precondition(inspectorContainer?.subviews.isEmpty == false)
            precondition((sidebarStack?.fittingSize.height ?? 0) > 0)
        }
        // A real image's intrinsic size used to grow this window to >6000pt tall.
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1200, pixelsHigh: 6000,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let imageURL = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("tall.png")
        try! bitmap.representation(using: .png, properties: [:])!.write(to: imageURL)
        items = [HudInboxItem(itemId: "tall", receivedAt: "", createdAtMs: 0,
            intentTag: "default_inbox", title: "Synthetic tall image", textContent: "Synthetic text",
            voiceTranscript: nil, sourceApp: nil, otpCode: nil, otpSender: nil, processed: false,
            files: [HudStoredFile(fileName: "tall.png", absPath: imageURL.path,
                mimeType: "image/png", sizeBytes: 1, sha256: nil)])]
        selectedItemId = "tall"
        panel.setContentSize(NSSize(width: 840, height: 560))
        panel.alphaValue = 0
        panel.orderBack(nil)
        rebuildSidebarAndInspector()
        func settle() {
            panel.layoutIfNeeded()
            for _ in 0..<5 { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        }
        settle()
        precondition(panel.frame.width <= 840 && panel.frame.height <= 560, "Image enlarged window")
        selectDetailTab(1)
        panel.setContentSize(NSSize(width: 680, height: 440))
        settle()
        precondition(panel.frame.height == 440, "Hidden inspector constrains mirror")
        selectDetailTab(0)
        settle()
        precondition(panel.frame.height == panel.screen!.visibleFrame.height, "Inbox did not use maximum usable height")
        panel.setContentSize(NSSize(width: 680, height: 440))
        settle()
        precondition(panel.frame.width == 680 && panel.frame.height < 560, "Narrow inbox cannot fit")
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap { descendants($0) } }
        let close = descendants(inspectorContainer!).compactMap { $0 as? NSButton }.first { $0.title.hasSuffix("(Esc)") }!
        let actions = close.enclosingScrollView!
        precondition(actions.hasHorizontalScroller && actions.documentView!.frame.width > actions.contentView.bounds.width,
            "Narrow action row must scroll to reach all buttons")
        precondition(close.frame.maxX <= actions.documentView!.bounds.maxX && close.frame.height > 0)
        let existingPane = inspectorContainer!.subviews.first!
        let textView = descendants(inspectorContainer!).compactMap { $0 as? NSTextView }.first!
        textView.setSelectedRange(NSRange(location: 1, length: 4))
        handleEnvelope(HudIncomingEnvelope(type: "sync_items", items: items, item: nil, toast: nil, status: nil, itemId: nil))
        precondition(inspectorContainer!.subviews.first === existingPane, "Unchanged sync replaced detail")
        precondition(textView.selectedRange() == NSRange(location: 1, length: 4), "Sync lost text selection")
        items.append(HudInboxItem(itemId: "other", receivedAt: "", createdAtMs: 1,
            intentTag: "default_inbox", title: "Other", textContent: "Unrelated update", voiceTranscript: nil,
            sourceApp: nil, otpCode: nil, otpSender: nil, processed: false, files: []))
        refreshDetailPanelIfVisible()
        precondition(sidebarStack?.arrangedSubviews.count == 2)
        precondition(inspectorContainer!.subviews.first === existingPane, "Unrelated item replaced detail")
        items[0].processed = true
        refreshDetailPanelIfVisible()
        precondition(inspectorContainer!.subviews.first !== existingPane, "Changed detail failed to refresh")
        items[0].processed = false
        refreshDetailPanelIfVisible()
        precondition(!panel.hidesOnDeactivate, "System hides pinned panel on app switch")
        precondition(panel.level == .normal)
        pinButton?.performClick(nil)
        precondition(isDetailPinned && panel.level == .floating)
        precondition(pinButton!.title == pinButton!.attributedTitle.string)
        windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification, object: panel))
        precondition(panel.isVisible, "Pinned inbox hid on focus loss")
        pinButton?.performClick(nil)
        precondition(!isDetailPinned && panel.level == .normal)
        windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification, object: panel))
        precondition(!panel.isVisible, "Unpinned inbox stayed on focus loss")
        panel.orderBack(nil)
        let image = descendants(inspectorContainer!).compactMap { $0 as? ScaledPreviewImageView }.first!
        let click = NSEvent.mouseEvent(with: .leftMouseUp, location: image.convert(NSPoint(x: image.bounds.midX, y: image.bounds.midY), to: nil), modifierFlags: [], timestamp: 0,
            windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        image.mouseDown(with: click)
        image.mouseUp(with: click)
        guard let viewer = imagePreview else { fatalError("Image click did not open preview") }
        precondition(viewer.window!.isVisible && panel.isVisible)
        precondition(viewer.window!.parent === panel)
        precondition(panel.screen!.visibleFrame.contains(viewer.window!.frame))
        windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification, object: panel))
        precondition(panel.isVisible, "Opening image dismissed parent")
        let fit = viewer.scroll.magnification
        precondition(fit > 0 && fit < 1, "Tall image not fitted")
        precondition(6000 * fit <= viewer.scroll.contentView.frame.height + 1)
        viewer.zoomIn()
        precondition(viewer.scroll.magnification > fit)
        viewer.zoomOut()
        precondition(abs(viewer.scroll.magnification - fit) < 0.001)
        viewer.actualSize()
        precondition(viewer.scroll.magnification == 1)
        viewer.fitImage()
        precondition(viewer.scroll.magnification < 1)
        viewer.scroll.magnification = 0.7
        NotificationCenter.default.post(name: NSScrollView.didEndLiveMagnifyNotification, object: viewer.scroll)
        viewer.windowDidResize(Notification(name: NSWindow.didResizeNotification, object: viewer.window))
        precondition(abs(viewer.scroll.magnification - 0.7) < 0.001, "Resize discarded gesture zoom")
        viewer.fitImage()
        precondition(viewer.scroll.magnification < 0.7, "Explicit fit no longer works")
        viewer.window?.cancelOperation(nil)
        precondition(imagePreview == nil && !viewer.window!.isVisible && panel.isVisible)
        precondition(image.accessibilityPerformPress())
        let other = imagePreview!
        closeDetailPanel()
        precondition(imagePreview == nil && !other.window!.isVisible && !panel.isVisible)
        panel.orderBack(nil)
        // Simulate a smaller usable region, keeping AppKit on the actual display.
        let visible = panel.screen!.visibleFrame
        let screen = NSRect(x: visible.minX + 50, y: visible.minY + 50, width: 1024, height: 700)
        panel.setFrame(NSRect(x: -1400, y: -1200, width: 1400, height: 1800), display: false)
        constrainDetailPanelToScreen(visibleFrame: screen)
        settle()
        precondition(screen.contains(panel.frame), "Window not clamped inside usable display: \(panel.frame), expected \(screen)")
        precondition(panel.maxSize == screen.size)
        panel.cancelOperation(nil)
        precondition(!panel.isVisible, "Escape did not hide window")
        panel.orderBack(nil)
        panel.performClose(nil)
        precondition(!panel.isVisible, "Close button did not close window")
        // Closing keeps the reusable panel alive.
        panel.orderBack(nil)
        precondition(panel.isVisible)
        items = (0..<25).map { i in
            HudInboxItem(itemId: "fixture-\(i)", receivedAt: "", createdAtMs: Double(i),
                intentTag: "default_inbox", title: "Fixture", textContent: "Text",
                voiceTranscript: nil, sourceApp: nil, otpCode: nil, otpSender: nil, processed: false, files: [])
        }
        selectedItemId = "fixture-24"
        rebuildSidebarAndInspector()
        precondition(selectedItemId == "fixture-24")
        items = []
        selectedItemId = nil
        rebuildSidebarAndInspector()
        precondition(sidebarStack?.arrangedSubviews.count == 1)

        // Verify WeChat Context tab & multi-line title hit-testing routes clicks to ClickableRowView
        selectDetailTab(2)
        precondition(wechatContent?.isHidden == false && inboxContent?.isHidden == true && mirrorContent?.isHidden == true)
        wxArticles = [
            HudWeChatArticleSummary(id: 156, title: "DeepSeek SuperAgent architecture and engineering practice long wrapping title", author: "A", url: "https://example.com/156",
                user_notes: "", status: "light_done", triage: "process_later", process_level: "light",
                short_summary: "Summary 1", source_md_path: "", note_md_path: "", created_at: "2026-11-18T10:00:00Z", isFallbackNote: false),
            HudWeChatArticleSummary(id: 155, title: "Enterprise AI knowledge base compilation and semantic layer long wrapping title", author: "B", url: "https://example.com/155",
                user_notes: "", status: "light_done", triage: "process_later", process_level: "light",
                short_summary: "Summary 2", source_md_path: "", note_md_path: "", created_at: "2026-11-18T09:00:00Z", isFallbackNote: false)
        ]
        selectedWxArticleId = 156
        rebuildWeChatSidebar()
        panel.contentView?.layoutSubtreeIfNeeded()
        guard let wxStack = wxSidebarStack, wxStack.arrangedSubviews.count == 2,
              let secondRow = wxStack.arrangedSubviews[1] as? ClickableRowView,
              let titleLabel = secondRow.subviews.last as? NSTextField else {
            fatalError("Missing WeChat sidebar rows")
        }
        precondition(!titleLabel.isSelectable, "Wrapping label must not swallow clicks via text selection")
        let titleMidInRow = NSPoint(x: titleLabel.frame.midX, y: titleLabel.frame.midY)
        let titleMidInStackSuper = secondRow.convert(titleMidInRow, to: wxStack.superview)
        precondition(wxStack.hitTest(titleMidInStackSuper) === secondRow, "Clicking on wrapping article title must hit ClickableRowView")
        secondRow.onClick?()
        precondition(selectedWxArticleId == 155, "Clicking second WeChat row must select article 155")

        closeDetailPanel()
        print("APPKIT_WINDOW_AND_INBOX_LAYOUT_OK")
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let delegate = OmsMacHudAppDelegate(socketPath: "/tmp/unused-hud-window-test.sock", parentPid: getppid())
delegate.verifyWindowConstruction()
`;
  const swift = path.join(dir, "main.swift"), binary = path.join(dir, "window-test");
  fs.writeFileSync(swift, production + fixture);
  execFileSync("swiftc", [swift, "-framework", "Cocoa", "-framework", "PDFKit", "-framework", "Quartz", "-framework", "AVFoundation", "-framework", "WebKit", "-o", binary], { timeout: 45000 });
  const result = spawnSync(binary, { encoding: "utf8", timeout: 15000 });
  if (result.status !== 0) throw new Error(`Window fixture failed: ${result.signal}\n${result.stdout}\n${result.stderr}`);
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain("NSInternalInconsistencyException");
  expect(result.stderr).not.toContain("Unable to simultaneously satisfy constraints");
  expect(result.stdout).toContain("APPKIT_WINDOW_AND_INBOX_LAYOUT_OK");
}, 65000);
