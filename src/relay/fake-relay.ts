import http from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

type QueueItem = any;

export class FakeRelayServer {
  private server: http.Server | null = null;
  private readonly queue: QueueItem[] = [];
  private readonly waiters: Array<(item: QueueItem | null) => void> = [];
  private readonly acks: string[] = [];
  private readonly replies: Array<Record<string, unknown>> = [];
  private readonly webhooks: Array<Record<string, unknown>> = [];
  private baseUrl = "";

  enqueue(item: unknown): void {
    this.queue.push(item);
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
  }

  get acked(): string[] {
    return [...this.acks];
  }

  get replied(): Array<Record<string, unknown>> {
    return [...this.replies];
  }

  get sentWebhooks(): Array<Record<string, unknown>> {
    return [...this.webhooks];
  }

  private createMcpServer(): McpServer {
    const mcpServer = new McpServer({ name: "fake-relay", version: "1.0.0" });

    mcpServer.registerTool(
      "endpoint_inbox_next",
      { inputSchema: z.object({ wait_s: z.number().optional() }).passthrough() },
      async (args: any) => {
        const waitS = typeof args?.wait_s === "number" ? args.wait_s : 0;
        const next = this.queue.find((item) => !item?.__acked);
        if (next) {
          return { content: [{ type: "text", text: JSON.stringify({ item: next }) }] };
        }

        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            const index = this.waiters.indexOf(resolveItem);
            if (index >= 0) this.waiters.splice(index, 1);
            resolve({ content: [{ type: "text", text: JSON.stringify({ item: null }) }] });
          }, Math.max(0, waitS * 1000));

          const resolveItem = (item: QueueItem | null) => {
            clearTimeout(timer);
            resolve({ content: [{ type: "text", text: JSON.stringify({ item }) }] });
          };

          this.waiters.push(resolveItem);
        });
      },
    );

    mcpServer.registerTool(
      "endpoint_inbox_ack",
      { inputSchema: z.object({ message_id: z.string() }).passthrough() },
      async (args: any) => {
        this.acks.push(args.message_id);
        const item = this.queue.find((entry) => entry?.message_id === args.message_id);
        if (item) item.__acked = true;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );

    mcpServer.registerTool(
      "endpoint_reply",
      { inputSchema: z.object({ message_id: z.string() }).passthrough() },
      async (args: any) => {
        this.replies.push(args);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );

    mcpServer.registerTool(
      "run_webhook_send",
      { inputSchema: z.object({}).passthrough() },
      async (args: any) => {
        this.webhooks.push(args);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );

    return mcpServer;
  }

  async start(): Promise<string> {
    const httpServer = http.createServer((req, res) => {
      const server = this.createMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      server.connect(transport).then(() => {
        transport.handleRequest(req, res).catch((error: unknown) => {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end(String(error));
          }
        });
      });
    });

    this.server = httpServer;

    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(0, "127.0.0.1", () => resolve());
    });

    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
    return this.baseUrl;
  }

  get url(): string {
    return this.baseUrl;
  }

  get mcpUrl(): string {
    return `${this.baseUrl}/mcp`;
  }

  async close(): Promise<void> {
    if (this.server) {
      await new Promise<void>((resolve, reject) => {
        this.server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
    this.server = null;
  }
}