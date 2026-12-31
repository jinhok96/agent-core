import { execFile, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** 진입점이 맨 먼저 openVault 로 정한다. */
export let vaultDir = "";
let VAULT_PATH = "";
export function openVault(dir: string) {
  vaultDir = dir;
  VAULT_PATH = join(dir, "vault.enc");
}
const KEYCHAIN_SERVICE = "paseo-secret-manager";
const KEYCHAIN_ACCOUNT = "vault-key";
/** `security find-generic-password` 가 항목이 없을 때 내는 종료 코드. */
const ITEM_NOT_FOUND = 44;

export interface Secret {
  id: string;
  name: string;
  /** null 이면 전역, 아니면 프로젝트(원본 레포) 절대 경로. */
  scope: string | null;
  description: string;
  value: string;
  updatedAt: string;
}

interface EncryptedFile {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

let cachedKey: Buffer | null = null;

async function keychainKey(): Promise<Buffer | null> {
  try {
    const { stdout } = await run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"]);
    return Buffer.from(stdout.trim(), "hex");
  } catch (error) {
    if ((error as { code?: number }).code === ITEM_NOT_FOUND) return null;
    throw error;
  }
}

/** 키를 명령 인자로 넘기면 그 순간 `ps` 로 보이므로 `security -i` 의 표준 입력으로 넘긴다. */
function saveKeychainKey(key: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 && !stderr.trim() ? resolve() : reject(new Error(`Keychain 에 키를 저장하지 못했습니다: ${stderr.trim() || code}`))));
    child.stdin.end(`add-generic-password -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${key.toString("hex")} -U\n`);
  });
}

/** 마스터 키는 macOS Keychain 에 둔다. 금고 파일이 있는데 키가 없으면 새 키를 만들지 않는다(기존 값을 못 읽게 됨). */
async function masterKey(): Promise<Buffer> {
  if (cachedKey) return cachedKey;
  let key = await keychainKey();
  if (!key) {
    if (existsSync(VAULT_PATH)) throw new Error(`Keychain 에 ${KEYCHAIN_SERVICE} 키가 없어 ${VAULT_PATH} 를 열 수 없습니다`);
    key = randomBytes(32);
    await saveKeychainKey(key);
  }
  if (key.length !== 32) throw new Error(`Keychain 의 ${KEYCHAIN_SERVICE} 키 길이가 맞지 않습니다`);
  cachedKey = key;
  return key;
}

async function load(): Promise<Secret[]> {
  if (!existsSync(VAULT_PATH)) return [];
  const file = JSON.parse(await readFile(VAULT_PATH, "utf8")) as EncryptedFile;
  const decipher = createDecipheriv("aes-256-gcm", await masterKey(), Buffer.from(file.iv, "base64"));
  decipher.setAuthTag(Buffer.from(file.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]);
  return (JSON.parse(plain.toString("utf8")) as { secrets: Secret[] }).secrets;
}

async function store(secrets: Secret[]) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await masterKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify({ secrets }), "utf8"), cipher.final()]);
  const file: EncryptedFile = { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  await mkdir(vaultDir, { recursive: true, mode: 0o700 });
  const tmp = `${VAULT_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify(file), { mode: 0o600 });
  await rename(tmp, VAULT_PATH);
}

/** 읽기-수정-쓰기가 겹치지 않게 한 줄로 세운다. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

export function readSecrets(): Promise<Secret[]> {
  return serial(load);
}

export function upsertSecret(input: { id?: string; name: string; scope: string | null; description: string; value?: string }) {
  return serial(async () => {
    const secrets = await load();
    const duplicate = secrets.find((s) => s.name === input.name && s.scope === input.scope && s.id !== input.id);
    if (duplicate) throw new Error(`같은 범위에 ${input.name} 이(가) 이미 있습니다`);
    const updatedAt = new Date().toISOString();
    const existing = input.id ? secrets.find((s) => s.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("시크릿을 찾지 못했습니다");
    if (existing) {
      Object.assign(existing, { name: input.name, scope: input.scope, description: input.description, updatedAt });
      if (input.value) existing.value = input.value;
      await store(secrets);
      return existing.id;
    }
    if (!input.value) throw new Error("값을 입력하세요");
    const id = randomUUID();
    secrets.push({ id, name: input.name, scope: input.scope, description: input.description, value: input.value, updatedAt });
    await store(secrets);
    return id;
  });
}

export function deleteSecret(id: string) {
  return serial(async () => {
    const secrets = await load();
    await store(secrets.filter((s) => s.id !== id));
  });
}

/** 프로젝트 시크릿이 같은 이름의 전역 시크릿을 덮는다. */
export function visibleSecrets(secrets: Secret[], project: string | null): Secret[] {
  const byName = new Map<string, Secret>();
  for (const s of secrets) if (s.scope === null) byName.set(s.name, s);
  for (const s of secrets) if (project && s.scope === project) byName.set(s.name, s);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
