import { expect, open, test } from "nsh/test";

test("native app connects, preselects the linked episode and submits an MP4 task", async () => {
  const app = await open("./App.tsx", {network: "live"});
  expect(app.enabled("role:button[連線]")).toBe(false);
  await app.type("id:mcp-token", "fixture-token");
  await app.press("role:button[連線]");
  await app.waitFor("id:course-link");
  expect(app.enabled("id:submit")).toBe(false);
  await app.type("id:course-link", "https://www.bilibili.com/video/BV16mx46LESe/?p=2");
  await app.press("role:button[解析連結]");
  await app.waitFor("鍵合與檢測");
  await app.waitFor("勾選 1 / 200");
  await app.press("id:submit");
  await app.waitFor("已建立 1 筆下載任務。");
  await app.waitFor("既有課程");
  await app.press("role:button[詳情]");
  await app.waitFor("/fixture/既有課程.mp4");
  await app.press("role:button[關閉詳情]");
  await app.press("role:button[繼續]");
  await app.waitFor("已繼續。");
  await app.press("role:button[取消]");
  await app.waitFor("role:button[確認取消]");
  await app.press("role:button[保留任務]");
  await app.waitFor("role:button[確認取消]", {state: "gone"});
});

test("wrong token stays disconnected", async () => {
  const app = await open("./App.tsx", {network: "live"});
  await app.type("id:mcp-token", "wrong");
  await app.press("role:button[連線]");
  await app.waitFor("MCP 驗證失敗，請確認舊版 Bili23 的權杖與設定。");
  await app.waitFor("本機引擎未連線");
});

test("rejects external URLs and discards the prior selection when the URL changes", async () => {
  const app = await open("./App.tsx", {network: "live"});
  await app.type("id:mcp-token", "fixture-token");
  await app.press("role:button[連線]");
  await app.waitFor("id:course-link");
  await app.type("id:course-link", "https://www.bilibili.com/video/BV16mx46LESe/");
  await app.press("role:button[解析連結]");
  await app.waitFor("勾選 1 / 200");
  await app.clear("id:course-link");
  await app.type("id:course-link", "https://bilibili.com.invalid/video/BV16mx46LESe/");
  expect(app.enabled("id:submit")).toBe(false);
  await app.press("role:button[解析連結]");
  await app.waitFor("請輸入 B 站 HTTPS 連結、b23.tv 短網址或 BV／av／ep／ss 編號。");
});
