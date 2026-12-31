#!/usr/bin/env node
import http from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHttpHandler, createServer, find, SOURCES } from "./server.js";
import { refreshDeals } from "./deals.js";
import { startReminder } from "./reminder.js";
import { createWebHandler, pagesEnabled } from "./web.js";
import * as pais from "./sources/pais.js";

const [command, ...rest] = process.argv.slice(2);

if (command === "find") {
  console.log(JSON.stringify(await find({ need: rest.join(" ") }), null, 1));
} else if (command === "refresh") {
  console.error(`${await pais.refresh()} Pais Plus benefits saved`);
} else if (process.env.MCP_TRANSPORT === "http") {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST || "127.0.0.1";
  pais.refreshIfStale();
  refreshDeals(SOURCES);
  startReminder(SOURCES);
  http.createServer(createHttpHandler()).listen(port, host, () => console.error(`il-clubs MCP on ${host}:${port}/mcp`));
  if (pagesEnabled()) {
    const pagesPort = Number(process.env.PAY_PORT ?? 8080);
    http.createServer(createWebHandler(SOURCES)).listen(pagesPort, host, () => console.error(`login, pay and vouchers pages on ${host}:${pagesPort}`));
  }
} else {
  await createServer().connect(new StdioServerTransport());
}
