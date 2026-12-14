import AppKit
import CoreAudio
import Darwin
import Foundation

var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
    mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
var size: UInt32 = 0
let system = AudioObjectID(kAudioObjectSystemObject)
guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { exit(1) }
var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
if !ids.isEmpty {
    let status = ids.withUnsafeMutableBytes {
        AudioObjectGetPropertyData(system, &address, 0, nil, &size, $0.baseAddress!)
    }
    guard status == noErr else { exit(1) }
}
var bundles = Set<String>()
for id in ids {
    var runningAddress = AudioObjectPropertyAddress(mSelector: kAudioProcessPropertyIsRunningInput,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var running: UInt32 = 0
    var runningSize = UInt32(MemoryLayout<UInt32>.size)
    guard AudioObjectGetPropertyData(id, &runningAddress, 0, nil, &runningSize, &running) == noErr else { exit(1) }
    guard running != 0 else { continue }
    var pidAddress = AudioObjectPropertyAddress(mSelector: kAudioProcessPropertyPID,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var pid: pid_t = 0
    var pidSize = UInt32(MemoryLayout<pid_t>.size)
    guard AudioObjectGetPropertyData(id, &pidAddress, 0, nil, &pidSize, &pid) == noErr else { exit(1) }
    if let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier {
        bundles.insert(bundle.lowercased())
        continue
    }
    // Some audio processes are helper executables, not NSRunningApplications.
    // Resolve their containing application without reporting process paths.
    var buffer = [CChar](repeating: 0, count: 4096)
    let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
    guard length > 0 else { exit(1) }
    let path = String(cString: buffer).lowercased()
    if path.contains("/whatsapp.app/") { bundles.insert("net.whatsapp.whatsapp") }
    if path.contains("/zoom.us.app/") { bundles.insert("us.zoom.xos") }
    if path.contains("/microsoft teams.app/") { bundles.insert("com.microsoft.teams2") }
    if path.contains("/google chrome.app/") { bundles.insert("com.google.chrome") }
    if path.contains("/safari.app/") { bundles.insert("com.apple.safari") }
    if path.contains("/microsoft edge.app/") { bundles.insert("com.microsoft.edgemac") }
}
let data = try JSONSerialization.data(withJSONObject: Array(bundles).sorted())
print(String(decoding: data, as: UTF8.self))
