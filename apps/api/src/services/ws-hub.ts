import type { WsEvent } from "@judif/shared";
import type { WebSocket } from "ws";

export class WsHub {
  private clients = new Set<WebSocket>();

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    ws.on("close", () => {
      this.clients.delete(ws);
    });
    ws.on("error", () => {
      this.clients.delete(ws);
    });
  }

  broadcast(event: WsEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.readyState === 1) {
        client.send(serialized);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
