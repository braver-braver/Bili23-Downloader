import { open, test } from "nsh/test";

test("managed launch connects with its session token without user input", async () => {
  const app = await open("./App.tsx", {network: "live"});
  await app.waitFor("本機引擎已連線");
  await app.waitFor("id:course-link");
  await app.waitFor("id:mcp-token", {state: "gone"});
});
