import { connect } from "node:net";

/** 이 맥의 localhost 포트에 붙을 수 있는지. 개발 서버마다 IPv4·IPv6 가운데 하나에만 떠 있을 수 있어 둘 다 본다. */
export async function portOpen(port: number) {
  const tries = ["127.0.0.1", "::1"].map(
    (host) =>
      new Promise<boolean>((resolve) => {
        const socket = connect({ host, port, timeout: 1_000 });
        const done = (ok: boolean) => {
          socket.destroy();
          resolve(ok);
        };
        socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
      }),
  );
  return (await Promise.all(tries)).includes(true);
}
