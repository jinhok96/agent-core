// Paseo 가 디버깅 포트(--remote-debugging-port=9333) 없이 열리면 바로 종료하고 포트를 붙여 다시 연다.
// Dock·Spotlight·로그인 항목·앱 자체 업데이트 재시작처럼 포트를 안 붙이는 경로를 모두 잡는다.
// Paseo 플러그인 ab-browser 의 네이티브 탭이 이 포트를 쓴다. 설치: ./install.sh
import AppKit

let bundleID = "sh.paseo.desktop"
let appPath = "/Applications/Paseo.app"
let flag = "--remote-debugging-port=9333"
// 이보다 오래 떠 있던 앱은 사용 중으로 보고 건드리지 않는다(가드가 늦게 뜬 경우).
let youngSeconds: TimeInterval = 60

func log(_ s: String) {
    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd HH:mm:ss"
    print("\(f.string(from: Date())) \(s)"); fflush(stdout)
}

func args(of pid: pid_t) -> String {
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/ps")
    p.arguments = ["-o", "args=", "-p", String(pid)]
    let out = Pipe(); p.standardOutput = out
    try? p.run(); p.waitUntilExit()
    return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
}

var relaunching = false
// 다시 연 앱에도 포트가 없으면 또 시도하되, 2분 안에 3번을 넘기면 멈춘다(무한 재시작 방지).
var attempts: [Date] = []

func check(_ app: NSRunningApplication) {
    guard app.bundleIdentifier == bundleID, !relaunching else { return }
    let a = args(of: app.processIdentifier)
    if a.isEmpty || a.contains("--remote-debugging-port") { return }
    if let t = app.launchDate, Date().timeIntervalSince(t) > youngSeconds {
        log("포트 없이 \(Int(Date().timeIntervalSince(t)))초째 떠 있는 Paseo(pid \(app.processIdentifier))는 건드리지 않음")
        return
    }
    attempts = attempts.filter { Date().timeIntervalSince($0) < 120 }
    if attempts.count >= 3 {
        log("2분 안에 3번 다시 열어도 포트가 붙지 않아 멈춤(pid \(app.processIdentifier))")
        return
    }
    attempts.append(Date())
    relaunching = true
    log("포트 없이 열린 Paseo(pid \(app.processIdentifier)): 종료 후 포트를 붙여 다시 엶")
    app.terminate()
    DispatchQueue.global().async {
        // 이전 프로세스가 Launch Services 에서 완전히 빠지기 전에 open 하면 --args 가 버려진다.
        for i in 0..<120 {
            if NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty { break }
            if i == 40 { app.forceTerminate() }
            Thread.sleep(forTimeInterval: 0.5)
        }
        Thread.sleep(forTimeInterval: 2)
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-a", appPath, "--args", flag]
        try? p.run(); p.waitUntilExit()
        log("다시 엶(open 종료 코드 \(p.terminationStatus))")
        DispatchQueue.main.async { relaunching = false }
    }
}

let ws = NSWorkspace.shared
ws.notificationCenter.addObserver(forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main) { n in
    if let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { check(app) }
}
log("가드 시작")
ws.runningApplications.forEach(check)
RunLoop.main.run()
