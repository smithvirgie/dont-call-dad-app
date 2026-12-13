// Local stand-in for the Cloudflare Worker. Not used by GitHub Pages.
//   STRIPE_SECRET_KEY=rk_live_... node functions/dev-server.mjs

import { createServer } from "node:http";
import { handleRequest } from "./verify-checkout.mjs";

const port = Number(process.env.PORT || 8787);
const env = {
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || "",
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || "",
};

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const host = req.headers.host || `127.0.0.1:${port}`;
  const request = new Request(`http://${host}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
  });
  const response = await handleRequest(request, env, globalThis.fetch);
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`verify listening on http://127.0.0.1:${port}/health`);
});
