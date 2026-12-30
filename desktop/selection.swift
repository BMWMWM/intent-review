// Called only by the user's explicit, opt-in hotkey. Read just the current selection.
import Foundation
import ApplicationServices

func selection() -> String? {
    guard AXIsProcessTrusted() else { return nil }
    let system = AXUIElementCreateSystemWide()
    var focus: CFTypeRef?
    guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focus) == .success,
          let item = focus, CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
    let element = unsafeBitCast(item, to: AXUIElement.self)
    var subrole: CFTypeRef?
    AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole)
    if let role = subrole as? String, role == "AXSecureTextField" { return nil }
    var selected: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute as CFString, &selected) == .success,
          let text = selected as? String, text.utf8.count <= 50000 else { return nil }
    return text
}
if let text = selection() {
    FileHandle.standardOutput.write(Data(text.utf8))
}

