import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { registerCampaignTools } from "../src/services/mcp/mcp-campaign-tools";

test("campana_correos ofrece solo lectura y nunca comparte el secreto ni errores internos", async (t) => {
  const before = process.env.WEB_ORDERS_API_KEY;
  const key = randomUUID();
  process.env.WEB_ORDERS_API_KEY = key;
  const server = new McpServer({name:"prueba", version:"1"});
  const client = new Client({name:"prueba",version:"1"});
  const [left,right] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    if (before === undefined) delete process.env.WEB_ORDERS_API_KEY;
    else process.env.WEB_ORDERS_API_KEY = before;
    await client.close();
    await server.close();
  });
  let calls=0;
  registerCampaignTools(server, async (url,init) => {
    calls++;
    assert.equal(url,"https://nicole-tienda-backapp.vercel.app/api/reyes/informe");
    assert.equal(init?.redirect,"error");
    assert.ok(!JSON.stringify(init).includes(key));
    const {payload} = JSON.parse(String(init?.body));
    assert.equal(new Headers(init?.headers).get("x-report-signature"),
      createHmac("sha256",key).update("nicole:campaign-report:v1:"+payload).digest("hex"));
    const {ts,...query} = JSON.parse(payload);
    assert.ok(Math.abs(Date.now()-ts)<60000);
    if(calls===1) assert.deepEqual(query,{estado:"todos",limite:10,pagina:1});
    if(calls===2) assert.deepEqual(query,{estado:"rechazado",limite:4,pagina:2});
    if(calls===3) return new Response(key,{status:403});
    if(calls===4) throw Error(key);
    return Response.json({campana:"regalos18",registros:[],enviados:1061});
  });
  await server.connect(left);
  await client.connect(right);
  const [tool] = (await client.listTools()).tools;
  assert.equal(tool.name,"campana_correos");
  assert.equal(tool.annotations?.readOnlyHint,true);
  const call=(args:Record<string,unknown>)=>client.callTool({name:tool.name,arguments:args});
  for(const args of [{},{estado:"rechazado",limite:4,pagina:2}]) {
    const out=await call(args);
    assert.match(JSON.stringify(out.content),/1061/);
  }
  for(const args of [{limite:51},{pagina:0},{estado:"enviar"},{},{}]) {
    const out=await call(args);
    assert.equal(out.isError,true);
    assert.ok(!JSON.stringify(out).includes(key));
  }
  delete process.env.WEB_ORDERS_API_KEY;
  assert.equal((await call({})).isError,true);
  assert.equal(calls,4);
});
