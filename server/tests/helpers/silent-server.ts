import { createServer, type AddressInfo, type Socket } from 'node:net';

/** Accepts TCP connections and never replies, like a paused container. */
export async function startSilentServer(port = 0) {
  const sockets = new Set<Socket>();
  let accepted = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    accepted += 1;
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    connections: () => accepted,
    stop: () =>
      new Promise<void>((resolve) => {
        sockets.forEach((socket) => socket.destroy());
        server.close(() => resolve());
      }),
  };
}

/** Finds a port with nothing listening on it by opening one and closing it again. */
export async function findClosedPort(): Promise<number> {
  const server = await startSilentServer();
  await server.stop();
  return server.port;
}
