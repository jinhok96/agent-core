//! 시험용 Paseo 앱(Windows). 창을 하나 띄우고, 창이 닫히면 진짜 앱처럼 설치기를 남기고 끝난다.
//! 이름이 Paseo-Setup-… 이면 그 설치기다. PASEO_UNINSTALL_KEY 아래의 버전을 이름에 적힌 것으로 바꾼 뒤 잠시 더 돈다.
#![windows_subsystem = "windows"]
use std::ffi::c_void;
use std::io::Write;
use std::process::Command;
use std::ptr::{null, null_mut};
use std::time::Duration;

type Handle = *mut c_void;
#[link(name = "user32")]
unsafe extern "system" {
    fn CreateWindowExW(extended: u32, class: *const u16, title: *const u16, style: u32, x: i32, y: i32, width: i32, height: i32, parent: Handle, menu: Handle, instance: Handle, data: *const c_void) -> Handle;
    fn IsWindow(window: Handle) -> i32;
    fn PeekMessageW(message: *mut [u64; 8], window: Handle, first: u32, last: u32, remove: u32) -> i32;
    fn DispatchMessageW(message: *const [u64; 8]) -> isize;
}

fn main() {
    let me = std::env::current_exe().unwrap();
    let dir = me.parent().unwrap();
    let name = me.file_stem().unwrap().to_string_lossy().into_owned();
    let log = |line: String| writeln!(std::fs::OpenOptions::new().create(true).append(true).open(dir.join("app.log")).unwrap(), "{line}").unwrap();
    if let Some(version) = name.strip_prefix("Paseo-Setup-") {
        let key = std::fs::read_to_string(dir.join("key")).unwrap();
        for (value, data) in [("DisplayName", format!("Paseo {version}")), ("DisplayVersion", version.into())] {
            Command::new("reg").args(["add", &key, "/v", value, "/d", &data, "/f"]).status().unwrap();
        }
        std::thread::sleep(Duration::from_secs(4));
        return log(format!("설치 끝 {version}"));
    }
    // 같은 폴더의 port 파일에 적힌 포트를 연다(디버깅 포트 대역).
    let _port = std::fs::read_to_string(dir.join("port")).ok().map(|port| std::net::TcpListener::bind(("127.0.0.1", port.trim().parse().unwrap())));
    log(format!("열림 {}", std::env::var("UPDATE_ONLY").unwrap_or("깨끗함".into())));
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
    unsafe {
        // WS_OVERLAPPEDWINDOW | WS_VISIBLE
        let window = CreateWindowExW(0, wide("STATIC").as_ptr(), wide("Paseo").as_ptr(), 0x10CF_0000, 0, 0, 300, 200, null_mut(), null_mut(), null_mut(), null());
        let mut message = [0u64; 8];
        while IsWindow(window) != 0 {
            while PeekMessageW(&mut message, null_mut(), 0, 0, 1) != 0 {
                DispatchMessageW(&message);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    log("닫힘".into());
    if let Some(setup) = std::fs::read_dir(dir).unwrap().flatten().find(|file| file.file_name().to_string_lossy().starts_with("Paseo-Setup-")) {
        Command::new(setup.path()).spawn().unwrap();
    }
}
