import { createServer } from "node:http";
import { listenOnFixtureHttpPort } from "./http-server.mjs";
import { readFixtureRequestBody } from "../http-request-body-fixture.mjs";

export async function deepseekImageFixture() {
  const calls = [];
  const result = {
    url: "https://example.org/posters",
    title: "城市摄影展",
    summary: "展览海报，来自画廊。",
    image: {
      url: "https://images.example.org/image/a%2Fb?sig=x%2By&size=full",
      thumbnail_url: "https://images.example.org/thumb",
      originurl: "https://example.org/poster.png",
      image_alt: "蓝色建筑海报"
    },
    content: []
  };
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/tools/search") return res.writeHead(404).end();
    const body = JSON.parse(await readFixtureRequestBody(req));
    calls.push({ body, authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: body.type, results: [result] }));
  });
  const port = await listenOnFixtureHttpPort(server);
  return {
    endpoint: `http://127.0.0.1:${port}`,
    result,
    calls,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  };
}
