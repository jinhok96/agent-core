//! Windows 의 프로세스를 JSON 으로 낸다. 다른 운영체제의 `lsof`·`ps` 를 대신하며 Windows 에만 설치된다(~/.local/share/agent-core/bin/win-procs.exe).
//!
//! 쓰기: win-procs [--listening] [--pid <번호,…>] [--name <실행 파일,…>] [--env <이름,…>]
//!   --listening  TCP 포트를 열어 둔 프로세스만
//!   --pid        그 번호의 프로세스만. 없는 번호는 결과에 없다(살아 있는지 볼 때 쓴다)
//!   --name       그 실행 파일만. 대소문자와 .exe 는 가리지 않는다
//!   --env        환경 변수 가운데 이름을 준 것만 env 에 싣는다. 주지 않으면 env 칸이 없다(시크릿이 섞이지 않게 전부 내는 길은 없다)
//!   조건을 여럿 주면 모두 맞는 것만 낸다.
//!
//! 출력: 한 줄짜리 배열. 순서는 pid 순이다.
//!   [{"pid":1234,"ppid":1,"name":"node.exe","started":1767139200000,"cwd":"C:\\repo\\app","command":"node server.js",
//!     "ports":[{"address":"127.0.0.1","port":3000}],"connections":0,"env":{"PORT":"3000"}}]
//!   started 는 시작한 때(epoch 밀리초), cwd 는 끝에 \ 가 없는 지금 작업 폴더다.
//!   connections 는 이어져 있는(ESTABLISHED) TCP 연결의 수다. 받은 것과 건 것을 모두 센다.
//!   started·cwd·command·env 는 읽을 권한이 없으면(관리자 권한으로 돌거나 시스템 것) null 이다. env 에는 그 프로세스에 있는 이름만 있다.
//! 종료 코드: 0 성공(맞는 것이 없어도), 1 조회 실패, 2 쓰는 법이 틀림
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::fmt::Write;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::process::exit;

type Handle = *mut c_void;

#[repr(C)]
struct ProcessEntry {
    size: u32,
    usage: u32,
    pid: u32,
    heap: usize,
    module: u32,
    threads: u32,
    parent: u32,
    priority: i32,
    flags: u32,
    name: [u16; 260],
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
    fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
    fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn CloseHandle(handle: Handle) -> i32;
    fn GetProcessTimes(process: Handle, created: *mut u64, ended: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    fn ReadProcessMemory(process: Handle, address: usize, buffer: *mut c_void, size: usize, read: *mut usize) -> i32;
}
#[link(name = "ntdll", kind = "raw-dylib")]
unsafe extern "system" {
    fn NtQueryInformationProcess(process: Handle, class: i32, buffer: *mut c_void, size: u32, needed: *mut u32) -> i32;
}
#[link(name = "iphlpapi", kind = "raw-dylib")]
unsafe extern "system" {
    fn GetExtendedTcpTable(table: *mut c_void, size: *mut u32, sorted: i32, family: u32, class: i32, reserved: u32) -> u32;
}

const INVALID_HANDLE: Handle = -1isize as Handle;
const QUERY_LIMITED: u32 = 0x1000;
const VM_READ: u32 = 0x10;

/** 남의 메모리에서 읽는 구조체의 칸 자리. 32비트 프로세스는 자리와 포인터 크기가 다르다. */
struct Layout {
    pointer: usize,
    parameters: usize,
    cwd: usize,
    environment: usize,
    environment_size: usize,
}
const LAYOUT64: Layout = Layout { pointer: 8, parameters: 0x20, cwd: 0x38, environment: 0x80, environment_size: 0x3f0 };
const LAYOUT32: Layout = Layout { pointer: 4, parameters: 0x10, cwd: 0x24, environment: 0x48, environment_size: 0x290 };

struct Process(Handle);
impl Drop for Process {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

impl Process {
    fn open(pid: u32, access: u32) -> Option<Self> {
        let handle = unsafe { OpenProcess(access, 0, pid) };
        (!handle.is_null()).then_some(Self(handle))
    }

    fn query<const N: usize>(&self, class: i32) -> Option<[usize; N]> {
        let mut buffer = [0usize; N];
        let status = unsafe { NtQueryInformationProcess(self.0, class, buffer.as_mut_ptr().cast(), size_of_val(&buffer) as u32, std::ptr::null_mut()) };
        (status >= 0).then_some(buffer)
    }

    fn read(&self, address: usize, size: usize) -> Option<Vec<u8>> {
        let mut buffer = vec![0u8; size];
        let mut read = 0;
        let ok = unsafe { ReadProcessMemory(self.0, address, buffer.as_mut_ptr().cast(), size, &mut read) };
        (ok != 0 && read == size).then_some(buffer)
    }

    fn pointer(&self, address: usize, size: usize) -> Option<usize> {
        let mut bytes = [0u8; 8];
        bytes[..size].copy_from_slice(&self.read(address, size)?);
        Some(usize::from_le_bytes(bytes)).filter(|value| *value != 0)
    }

    /** (프로세스 매개변수의 주소, 칸 자리). */
    fn parameters(&self) -> Option<(usize, &'static Layout)> {
        // ProcessWow64Information: 32비트 프로세스면 32비트 PEB 의 주소, 아니면 0. ProcessBasicInformation 의 둘째 칸은 PEB 의 주소다.
        let (peb, layout) = match self.query::<1>(26)? {
            [0] => (self.query::<6>(0)?[1], &LAYOUT64),
            [peb] => (peb, &LAYOUT32),
        };
        Some((self.pointer(peb + layout.parameters, layout.pointer)?, layout))
    }

    fn cwd(&self) -> Option<String> {
        let (parameters, layout) = self.parameters()?;
        let field = parameters + layout.cwd;
        let length = u16::from_le_bytes(self.read(field, 2)?.try_into().ok()?);
        let path = text(&self.read(self.pointer(field + layout.pointer, layout.pointer)?, length.into())?);
        // 드라이브 루트(C:\)의 \ 는 남긴다.
        Some(if path.len() > 3 { path.trim_end_matches('\\').to_string() } else { path })
    }

    fn env(&self, names: &[String]) -> Option<Vec<(String, String)>> {
        let (parameters, layout) = self.parameters()?;
        let size = self.pointer(parameters + layout.environment_size, layout.pointer)?;
        let block = text(&self.read(self.pointer(parameters + layout.environment, layout.pointer)?, size.min(1 << 24))?);
        let entries: Vec<_> = block.split('\0').take_while(|entry| !entry.is_empty()).filter_map(|entry| entry.split_once('=')).collect();
        let found = |name: &String| entries.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| (name.clone(), value.to_string()));
        Some(names.iter().filter_map(found).collect())
    }

    fn command(&self) -> Option<String> {
        // ProcessCommandLineInformation. 앞의 UNICODE_STRING(길이와 주소, 16바이트) 뒤에 글이 붙는다. 메모리를 읽을 권한이 없어도 된다.
        let mut needed = 0;
        unsafe { NtQueryInformationProcess(self.0, 60, std::ptr::null_mut(), 0, &mut needed) };
        let mut buffer = vec![0u64; needed.div_ceil(8) as usize];
        let status = unsafe { NtQueryInformationProcess(self.0, 60, buffer.as_mut_ptr().cast(), needed, &mut needed) };
        if status < 0 || buffer.len() < 2 {
            return None;
        }
        let bytes: Vec<u8> = buffer.iter().flat_map(|word| word.to_le_bytes()).collect();
        let length = usize::from(u16::from_le_bytes([bytes[0], bytes[1]]));
        // 끝이나 사이에 null 을 넣는 프로그램이 있고, 셸은 null 이 든 글을 다루지 못한다.
        Some(text(bytes.get(16..16 + length)?).trim_end_matches('\0').replace('\0', " "))
    }

    fn started(&self) -> Option<u64> {
        let (mut created, mut ended, mut kernel, mut user) = (0, 0, 0, 0);
        let ok = unsafe { GetProcessTimes(self.0, &mut created, &mut ended, &mut kernel, &mut user) };
        // 1601년부터 센 100나노초를 1970년부터 센 밀리초로 바꾼다.
        (ok != 0).then(|| (created / 10_000).saturating_sub(11_644_473_600_000))
    }
}

fn text(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    String::from_utf16_lossy(&units)
}

/** 번호마다 (부모, 실행 파일 이름). */
fn processes() -> Option<BTreeMap<u32, (u32, String)>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(2, 0) };
    if snapshot == INVALID_HANDLE {
        return None;
    }
    let mut found = BTreeMap::new();
    let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
    entry.size = size_of::<ProcessEntry>() as u32;
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) };
    while more != 0 {
        let end = entry.name.iter().position(|unit| *unit == 0).unwrap_or(entry.name.len());
        found.insert(entry.pid, (entry.parent, String::from_utf16_lossy(&entry.name[..end])));
        more = unsafe { Process32NextW(snapshot, &mut entry) };
    }
    unsafe { CloseHandle(snapshot) };
    Some(found)
}

#[derive(Default)]
struct Sockets {
    /** 듣고 있는 (주소, 포트). */
    listening: Vec<(String, u16)>,
    connections: usize,
}

/** 번호마다 TCP 소켓. */
fn sockets() -> Option<BTreeMap<u32, Sockets>> {
    let mut found: BTreeMap<u32, Sockets> = BTreeMap::new();
    // (주소 종류, 한 줄의 크기, 상태·주소·포트·pid 의 자리). 표의 앞 4바이트는 줄 수다.
    for (family, row, state, address, port, owner) in [(2, 24, 0, 4, 8, 20), (23, 56, 48, 0, 20, 52)] {
        let mut size = 0;
        let mut table: Vec<u32> = Vec::new();
        // 묻는 사이에 표가 커지면 다시 묻는다. 5 는 TCP_TABLE_OWNER_PID_ALL, 122 는 ERROR_INSUFFICIENT_BUFFER 다.
        loop {
            let status = unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, family, 5, 0) };
            if status == 0 {
                break;
            }
            if status != 122 {
                return None;
            }
            size += 1024;
            table = vec![0; size.div_ceil(4) as usize];
        }
        let bytes: Vec<u8> = table.iter().flat_map(|word| word.to_le_bytes()).collect();
        let rows = table.first().map_or(0, |count| *count as usize);
        for line in bytes.get(4..).unwrap_or_default().chunks_exact(row).take(rows) {
            let pid = u32::from_le_bytes(line[owner..owner + 4].try_into().unwrap());
            // 2 는 MIB_TCP_STATE_LISTEN, 5 는 MIB_TCP_STATE_ESTAB 다.
            match line[state] {
                2 => {}
                5 => {
                    found.entry(pid).or_default().connections += 1;
                    continue;
                }
                _ => continue,
            }
            let host = if family == 2 {
                Ipv4Addr::new(line[address], line[address + 1], line[address + 2], line[address + 3]).to_string()
            } else {
                Ipv6Addr::from(<[u8; 16]>::try_from(&line[address..address + 16]).unwrap()).to_string()
            };
            found.entry(pid).or_default().listening.push((host, u16::from_be_bytes([line[port], line[port + 1]])));
        }
    }
    Some(found)
}

fn quote(value: &str) -> String {
    let mut out = String::from("\"");
    for letter in value.chars() {
        match letter {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            letter if (letter as u32) < 0x20 => write!(out, "\\u{:04x}", letter as u32).unwrap(),
            letter => out.push(letter),
        }
    }
    out + "\""
}

fn or_null<T>(value: Option<T>, show: impl Fn(T) -> String) -> String {
    value.map_or("null".into(), show)
}

fn usage(problem: &str) -> ! {
    eprintln!("{problem}\n쓰기: win-procs [--listening] [--pid <번호,…>] [--name <실행 파일,…>] [--env <이름,…>]");
    exit(2)
}

fn main() {
    let (mut listening, mut pids, mut names, mut variables) = (false, None, None, None);
    let mut args = std::env::args().skip(1);
    while let Some(option) = args.next() {
        if option == "--listening" {
            listening = true;
            continue;
        }
        let slot = match option.as_str() {
            "--pid" => &mut pids,
            "--name" => &mut names,
            "--env" => &mut variables,
            _ => usage(&format!("모르는 옵션: {option}")),
        };
        let values = args.next().unwrap_or_else(|| usage(&format!("{option} 의 값이 없습니다")));
        *slot = Some(values.split(',').map(|value| value.trim().to_string()).filter(|value| !value.is_empty()).collect::<Vec<_>>());
    }
    let pids: Option<Vec<u32>> =
        pids.map(|list| list.iter().map(|value| value.parse().unwrap_or_else(|_| usage(&format!("번호가 아닙니다: {value}")))).collect());
    let stem = |name: &str| name.to_lowercase().trim_end_matches(".exe").to_string();
    let names: Option<Vec<String>> = names.map(|list| list.iter().map(|name| stem(name)).collect());

    let (Some(all), Some(mut tcp)) = (processes(), sockets()) else {
        eprintln!("프로세스나 포트를 조회하지 못했습니다: {}", std::io::Error::last_os_error());
        exit(1);
    };
    let mut rows = Vec::new();
    for (pid, (parent, name)) in all {
        let open = tcp.remove(&pid).unwrap_or_default();
        // 0 은 프로세스가 아니라 시스템의 유휴 시간이다.
        if pid == 0
            || (listening && open.listening.is_empty())
            || pids.as_ref().is_some_and(|list| !list.contains(&pid))
            || names.as_ref().is_some_and(|list| !list.contains(&stem(&name)))
        {
            continue;
        }
        let info = Process::open(pid, QUERY_LIMITED);
        let memory = Process::open(pid, QUERY_LIMITED | VM_READ);
        let ports: Vec<_> = open.listening.iter().map(|(host, port)| format!("{{\"address\":{},\"port\":{port}}}", quote(host))).collect();
        let mut row = format!(
            "{{\"pid\":{pid},\"ppid\":{parent},\"name\":{},\"started\":{},\"cwd\":{},\"command\":{},\"ports\":[{}],\"connections\":{}",
            quote(&name),
            or_null(info.as_ref().and_then(Process::started), |time| time.to_string()),
            or_null(memory.as_ref().and_then(Process::cwd), |path| quote(&path)),
            or_null(info.as_ref().and_then(Process::command), |line| quote(&line)),
            ports.join(","),
            open.connections,
        );
        if let Some(wanted) = &variables {
            let pair = |(name, value): &(String, String)| format!("{}:{}", quote(name), quote(value));
            let env = memory.as_ref().and_then(|process| process.env(wanted));
            write!(row, ",\"env\":{}", or_null(env, |found| format!("{{{}}}", found.iter().map(pair).collect::<Vec<_>>().join(",")))).unwrap();
        }
        rows.push(row + "}");
    }
    println!("[{}]", rows.join(","));
}
