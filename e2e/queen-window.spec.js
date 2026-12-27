import { test, expect } from "./renderer-test.js";
import { join } from "node:path";
import { renderedFonts } from "./font-helper.js";
import { expectChannelLogo } from "./channel-logo-helper.js";

test("Queen shows the request fingerprint and names the exact device before removal", async ({ page }) => {
  await page.setViewportSize({ width: 365, height: 625 });
  await page.emulateMedia({ colorScheme: "dark" });
  const now = new Date().toISOString();
  let devices = [
    { id: "phone", name: "iPhone 16 Pro", pairedAt: now, lastSeenAt: now },
    { id: "tablet", name: "iPad Air", pairedAt: now, lastSeenAt: now }
  ];
  let pending = { id: "new", name: "MacBook Pro ①㉑", fingerprint: "C0D5 F486 40A7 4D16" };
  const actions = [];
  await page.route("https://queen.test/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/status") return route.fulfill({ json: { version: "1.2.0" } });
    if (path === "/api/devices") return route.fulfill({ json: { devices, request: pending } });
    if (path === "/api/devices/phone" && req.method() === "DELETE") {
      actions.push("delete phone");
      devices = devices.filter((device) => device.id !== "phone");
      return route.fulfill({ json: {} });
    }
    if (path === "/api/pairing/answer") {
      actions.push(req.postDataJSON());
      pending = null;
      return route.fulfill({ json: {} });
    }
    if (path === "/api/pairing")
      return route.fulfill({
        json: {
          code: "formicand-agent://pair?t=fake",
          qrSvg: "",
          fingerprint: "C0D5 F486 40A7 4D16",
          host: { name: "Home Mac" },
          expiresAt: new Date(Date.now() + 300000)
        }
      });
    if (path === "/api/model") return route.fulfill({ json: { hasKey: false, keyStore: "keychain" } });
    if (path === "/api/model/test") {
      const input = req.postDataJSON();
      if (!input.baseUrl.startsWith("https://"))
        return route.fulfill({
          status: 400,
          json: { field: "baseUrl", error: "地址需以 https:// 或 http:// 开头" }
        });
      actions.push(input.api);
      return route.fulfill({ json: { durationMs: 812 } });
    }
    return route.fulfill({ path: join("dist/agent/window", path) });
  });
  await page.goto("https://queen.test/index.html");
  const request = page.getByRole("dialog", { name: "配对请求" });
  await expect(request).toContainText("MacBook Pro ①㉑");
  await expect(request).toContainText("C0D5 F486 40A7 4D16");
  expect(await renderedFonts(page, "#request-title")).toContainEqual(
    expect.stringMatching(/^FormicandUISC-/)
  );
  expect(await renderedFonts(page, "#request-device")).toEqual(
    expect.arrayContaining(["FormicandSans-SemiBold", "FormicandUISC-SemiBold"])
  );
  expect(await renderedFonts(page, "#request-fingerprint")).toContainEqual(
    expect.stringMatching(/^FormicandMono-/)
  );
  await expect(request.getByRole("button", { name: "拒绝", exact: true })).toBeFocused();
  await expect
    .poll(() => page.locator(".brand img").evaluate((node) => node.naturalWidth))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(request).toBeHidden();
  expect(actions).toEqual([{ id: "new", allow: false }]);
  await page.emulateMedia({ colorScheme: "light" });
  const remove = page.getByRole("button", { name: "移除 iPhone 16 Pro" });
  const modal = page.getByRole("dialog", { name: "移除设备？" });
  await remove.click();
  await expect(modal).toContainText("iPhone 16 Pro");
  // The confirmation takes the theme's danger fill, its label the window colour.
  const confirm = modal.getByRole("button", { name: "移除设备" });
  await expect(confirm).toHaveCSS("background-color", "rgb(192, 54, 54)");
  await expect(confirm).toHaveCSS("color", "rgb(247, 246, 242)");
  await expect(modal.getByRole("button", { name: "取消" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  expect(actions).toHaveLength(1);
  await remove.click();
  await modal.getByRole("button", { name: "移除设备" }).click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除 iPad Air" })).toBeVisible();
  expect(actions).toEqual([{ id: "new", allow: false }, "delete phone"]);
  await page.getByRole("tab", { name: /模型/ }).click();
  await page.getByLabel("接口格式").selectOption("openai-responses");
  await page.getByLabel("模型地址").fill("invalid.example");
  await page.locator("#api-key").fill("test-placeholder");
  await page.getByLabel("模型名称").fill("fixture");
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.locator('[data-field="baseUrl"] .field-error')).toContainText("地址需以");
  await page.getByLabel("模型地址").fill("https://fixture.test");
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.locator("#model-banner")).toContainText("812 ms");
  expect(actions.at(-1)).toBe("openai-responses");
  expect(await page.locator("#model").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("Queen's window asks for a key once the address names another server", async ({ page }) => {
  const model = { api: "openai-completions", baseUrl: "https://first.test/v1", model: "fixture" };
  await page.route("https://queen.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/status") return route.fulfill({ json: { version: "1.2.0" } });
    if (path === "/api/devices") return route.fulfill({ json: { devices: [], request: null } });
    if (path === "/api/model") return route.fulfill({ json: { model, hasKey: true, keyStore: "keychain" } });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404, json: { error: "没有这个接口" } });
    return route.fulfill({ path: join("dist/agent/window", path) });
  });
  await page.goto("https://queen.test/index.html");
  await page.getByRole("tab", { name: /模型/ }).click();
  const address = page.getByLabel("模型地址");
  const key = page.locator("#api-key");
  const test = page.getByRole("button", { name: "测试连接" });
  await expect(address).toHaveValue(model.baseUrl);
  await address.fill("https://first.test/v2");
  await expect(key).toHaveAttribute("placeholder", "已保存，输入新 Key 替换");
  await expect(test).toBeEnabled();
  await address.fill("https://second.test/v1");
  await expect(key).toHaveAttribute("placeholder", "sk-...");
  await expect(test).toBeDisabled();
  await key.fill("test-placeholder");
  await expect(test).toBeEnabled();
});

test("Queen channels keep credentials local and show binding, uncertain delivery and revocation", async ({
  page
}) => {
  await page.setViewportSize({ width: 365, height: 625 });
  await page.addInitScript(() => {
    window.chrome ??= {};
    window.chrome.webview = {
      postMessage(message) {
        window.lastQueenAction = message;
      }
    };
  });
  const adapters = await Promise.all(
    ["weixin", "qqbot", "telegram", "discord", "slack"].map(async (name) => {
      const module = await import(`../dist/agent/channels/${name}.js`);
      const { id, fields, hint } = module[name];
      return { id, name: module[name].name, fields, hint, status: "未绑定" };
    })
  );
  const id = "feishu";
  const session = "abc";
  let channel = {
    id,
    name: "飞书",
    status: "未绑定",
    hint: "测试机器人",
    fields: [
      { key: "appId", label: "App ID" },
      { key: "appSecret", label: "App Secret", secret: true }
    ]
  };
  let removed = 0,
    submitted = false;
  await page.route("https://queen.test/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.fulfill({ path: join("dist/agent/window", path) });
    if (path === "/api/channels/feishu" && req.method() === "POST") {
      submitted = Object.keys(req.postDataJSON()).join(",") === "appId,appSecret";
      channel = { ...channel, status: "等待私聊验证", session, code: "绑定 A2B3C4D5" };
    }
    if (path === "/api/channels/feishu" && req.method() === "DELETE") {
      expect(url.searchParams.get("session")).toBe(session);
      removed++;
      channel = { ...channel, session: undefined, conversation: undefined, status: "未绑定" };
    }
    if (path.startsWith("/api/channels")) return route.fulfill({ json: [channel, ...adapters] });
    const responses = {
      "/api/status": { version: "0.3.0" },
      "/api/devices": { devices: [] },
      "/api/model": { hasKey: false, keyStore: "file" },
      "/api/pairing": {
        code: "formicand-agent://pair?t=fixture",
        qrSvg: "",
        host: { name: "Mac" },
        expiresAt: new Date(Date.now() + 60000)
      }
    };
    return route.fulfill({ json: responses[path] ?? {} });
  });
  await page.goto("https://queen.test/index.html");
  await page.getByRole("button", { name: "复制配对码" }).click({ timeout: 4000 });
  expect(await page.evaluate(() => window.lastQueenAction)).toEqual({
    action: "copy",
    text: "formicand-agent://pair?t=fixture"
  });
  await page.getByRole("tab", { name: "通道" }).click();
  const picker = page.locator("#channel-platform");
  await expect(picker.locator("option")).toHaveCount(6);
  await expectChannelLogo(page.locator("#channels"), id);
  for (const app of adapters) {
    await picker.selectOption(app.id);
    await expect(page.locator("#channel-name")).toHaveText(app.name);
    await expectChannelLogo(page.locator("#channels"), app.id);
    const inputs = page.locator("#channel-fields input");
    await expect(inputs).toHaveCount(app.fields.length);
    for (const [i, field] of app.fields.entries()) {
      await expect(inputs.nth(i)).toHaveValue("");
      await expect(inputs.nth(i)).toHaveAttribute("type", field.secret ? "password" : "text");
      await inputs.nth(i).fill("fixture");
    }
    expect(await page.locator("#channels").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await picker.selectOption(id);
  await expect(page.getByLabel("App Secret")).toHaveValue("");
  await page.getByLabel("App ID").fill("sample");
  const field = page.getByLabel("App Secret");
  await expect(field).toHaveAttribute("type", "password");
  await field.fill("fixture");
  await page.getByRole("button", { name: "开始绑定" }).click();
  await expect(page.getByText("绑定 A2B3C4D5")).toBeVisible();
  const copy = page.getByRole("button", { name: "复制绑定口令" });
  await expect(copy.locator("svg")).toBeVisible();
  await expect(copy.locator("use")).toHaveAttribute("href", "#i-copy");
  await copy.click();
  expect(await page.evaluate(() => window.lastQueenAction)).toEqual({
    action: "copy",
    text: "绑定 A2B3C4D5"
  });
  await expect(page.locator("#channel-copy")).toHaveText("已复制");
  await picker.selectOption("slack");
  await expect(page.locator("#channel-copy")).toBeHidden();
  await picker.selectOption(id);
  await expect(page.locator("#channel-copy")).toHaveText("复制");
  expect(await page.locator("#channels").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(field).toHaveCount(0);
  expect(submitted).toBe(true);
  channel = {
    ...channel,
    conversation: "sample",
    status: "已连接",
    unknown: 1,
    pending: 0,
    failed: 0,
    code: undefined
  };
  await expect(page.getByText(/待核对 1/)).toBeVisible();
  await expect(page.locator("#channel-copy")).toBeHidden();
  const revoke = page.getByRole("button", { name: "撤销绑定", exact: true });
  await revoke.click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(removed).toBe(0);
  await revoke.click();
  await page.getByRole("dialog").getByRole("button", { name: "撤销绑定" }).click();
  await expect(field).toHaveValue("");
  expect(removed).toBe(1);
  expect(await page.locator("#channels").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("Queen Weixin binding moves from scanning to a private PIN and the owner challenge", async ({
  page
}) => {
  await page.setViewportSize({ width: 365, height: 625 });
  const app = { id: "weixin", name: "微信 Bot", fields: [], hint: "扫码", status: "未绑定" };
  await page.route("https://queen.test/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!path.startsWith("/api/")) return route.fulfill({ path: join("dist/agent/window", path) });
    if (path.startsWith("/api/channels")) {
      if (req.method() === "POST" && !app.session)
        Object.assign(app, { session: "sample", qr: { svg: "<svg></svg>" }, status: "请用本人微信扫码" });
      else if (req.method() === "POST") {
        const data = req.postDataJSON();
        if (data.pin && data.session === app.session)
          Object.assign(app, { pin: false, qr: undefined, status: "等待私聊验证", code: "绑定 示例" });
      }
      return route.fulfill({ json: [app] });
    }
    const responses = {
      "/api/status": { version: "0.3.0" },
      "/api/devices": { devices: [] },
      "/api/model": { hasKey: false, keyStore: "file" },
      "/api/pairing": {
        code: "test",
        qrSvg: "",
        host: { name: "Mac" },
        expiresAt: new Date(Date.now() + 60000)
      }
    };
    return route.fulfill({ json: responses[path] ?? {} });
  });
  await page.goto("https://queen.test/index.html");
  await page.getByRole("tab", { name: "通道" }).click();
  await page.getByRole("button", { name: "开始绑定" }).click();
  const qr = page.getByRole("img", { name: "微信绑定二维码" });
  await expect(qr).toBeVisible();
  app.pin = true;
  const pin = page.getByLabel("微信验证码");
  await expect(pin).toHaveAttribute("type", "password");
  await pin.fill("0123");
  await page.getByRole("button", { name: "提交验证码" }).click();
  await expect(page.getByText("绑定 示例")).toBeVisible();
  await expect(qr).toHaveCount(0);
  await expect(pin).toHaveCount(0);
});

test("Queen GitHub device sign-in opens a fixed native action and preserves project selection across polls", async ({
  page
}) => {
  await page.setViewportSize({ width: 365, height: 625 });
  await page.addInitScript(() => {
    window.chrome ??= {};
    window.chrome.webview = {
      postMessage(action) {
        window.lastQueenAction = action;
      }
    };
  });
  const local = {
    id: "feishu",
    name: "飞书",
    fields: [{ key: "token", label: "口令", secret: true }],
    hint: "绑定",
    status: "未绑定"
  };
  const guest = {
    id: "github",
    name: "GitHub",
    configured: true,
    status: "未登录",
    hint: "登录后接收通知。"
  };
  let github = guest,
    installed = false,
    offline = false,
    lists = 0,
    checks = 0;
  const edits = [];
  const pushEdits = [];
  const project = { computer: "device-id", project: "project-id" };
  const entry = {
    id: 19,
    name: "sample/" + "long-repository-name-".repeat(4),
    enabled: false,
    available: true
  };
  await page.route("https://queen.test/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.fulfill({ path: join("dist/agent/window", path) });
    if (path.startsWith("/api/channels")) {
      if (path === "/api/channels/github/login") {
        github = {
          ...guest,
          code: "ABCD-EFGH",
          session: "challenge",
          status: "等待授权",
          hint: "请核对应用后授权。"
        };
      } else if (path === "/api/channels/github/push") {
        const input = req.postDataJSON();
        pushEdits.push(input);
        if (input.address.startsWith("http:"))
          return route.fulfill({ status: 400, json: { error: "请填写公网 HTTPS 地址" } });
        github = {
          ...github,
          push: { ...github.push, address: input.address },
          status: input.address ? "等待测试请求" : "定时查询中"
        };
      } else if (path === "/api/channels/github/repositories") {
        if (req.method() === "GET") {
          expect(url.searchParams.get("session")).toBe("signed-in");
          lists++;
          return route.fulfill({
            json: {
              session: github.session,
              repositories: installed ? [entry] : [],
              appSlug: "fixture-queen",
              targets: offline ? [] : [{ ...project, label: "Mac · 项目" }]
            }
          });
        }
        edits.push(req.postDataJSON());
      } else if (req.method() === "DELETE") {
        expect(url.searchParams.get("session")).toBe("signed-in");
        github = guest;
      } else checks++;
      return route.fulfill({ json: [local, github] });
    }
    if (path === "/api/status") return route.fulfill({ json: { version: "1.2.0" } });
    if (path === "/api/devices") return route.fulfill({ json: { devices: [], request: null } });
    return route.fulfill({ status: 404, json: { error: "没有这个接口" } });
  });
  await page.goto("https://queen.test/index.html");
  await page.getByRole("tab", { name: "通道" }).click();
  const platform = page.locator("#channel-platform");
  await platform.selectOption("github");
  await expectChannelLogo(page.locator("#channels"), "github");
  await expect(page.locator("#channel-fields input")).toHaveCount(0);
  await page.getByRole("button", { name: "登录 GitHub" }).click();
  await expect(page.getByText("ABCD-EFGH")).toBeVisible();
  expect(await page.evaluate(() => window.lastQueenAction)).toEqual({ action: "githubLogin" });
  await page.getByRole("button", { name: "复制登录码" }).click();
  expect(await page.evaluate(() => window.lastQueenAction)).toEqual({ action: "copy", text: "ABCD-EFGH" });
  github = {
    ...guest,
    session: "signed-in",
    conversation: "github-chat",
    push: { address: "", port: 47823, path: "/github/webhook" },
    account: "owner",
    connected: true,
    status: "已登录"
  };
  await page.evaluate(() => window.agentShown());
  await expect(page.locator("#github-info")).toContainText("安装此应用");
  await expect(page.locator("#channel-code")).toBeHidden();
  const install = page.getByRole("button", { name: "在 GitHub 安装" });
  await install.click();
  expect(await page.evaluate(() => window.lastQueenAction)).toEqual({
    action: "githubInstall",
    app: "fixture-queen"
  });
  installed = true;
  await page.getByRole("button", { name: "刷新列表" }).click();
  await page.locator("#github-target").selectOption("0");
  await expect(install).toBeHidden();
  const automatic = page.locator("#github-automatic");
  await expect(automatic).toBeChecked();
  await expect(page.getByRole("button", { name: "接收通知并自动派活" })).toBeVisible();
  await automatic.uncheck();
  const current = checks;
  await expect.poll(() => checks).toBeGreaterThan(current);
  await expect(page.locator("#github-target")).toHaveValue("0");
  await expect(automatic).not.toBeChecked();
  expect(lists).toBe(2);
  expect(await page.locator("#channels").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "接收通知", exact: true }).click();
  const save = page.getByRole("button", { name: "保存关联" });
  await expect(save).toBeVisible();
  await page.getByText("公网推送（可选）").click();
  await expect(page.locator("#github-forward")).toContainText("127.0.0.1:47823");
  const address = page.getByLabel("公网 HTTPS 地址");
  const enable = page.getByRole("button", { name: "启用推送" });
  await expect(enable).toBeDisabled();
  await address.fill("http://example.test");
  await enable.click();
  await expect(page.locator("#github-push-info")).toContainText("请填写公网 HTTPS 地址");
  await address.fill("https://first.example.test");
  const before = checks;
  await expect.poll(() => checks).toBeGreaterThan(before);
  await expect(address).toBeFocused();
  await expect(address).toHaveValue("https://first.example.test");
  await enable.click();
  await expect(page.locator("#channel-status")).toHaveText("等待测试请求");
  await expect(page.getByRole("button", { name: "重新测试" })).toBeVisible();
  await address.fill("https://second.example.test");
  await page.getByRole("button", { name: "保存并测试" }).click();
  await expect(page.getByRole("button", { name: "重新测试" })).toBeVisible();
  expect(await page.locator("#channels").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "停用推送" }).click();
  await expect(address).toHaveValue("");
  await expect(page.locator("#channel-status")).toHaveText("定时查询中");
  expect(pushEdits).toEqual(
    ["http://example.test", "https://first.example.test", "https://second.example.test", ""].map(
      (address) => ({ session: "signed-in", address })
    )
  );
  expect(lists).toBe(2);
  offline = true;
  Object.assign(entry, { enabled: true, target: project, automatic: true });
  await page.getByRole("button", { name: "刷新列表" }).click();
  await expect(page.locator("#github-target")).toHaveValue("missing");
  await expect(automatic).toBeChecked();
  await expect(save).toBeDisabled();
  await automatic.uncheck();
  await save.click();
  await expect(page.getByText("已保存，不自动派活。")).toBeVisible();
  await page.getByRole("button", { name: "停止接收此仓库的通知" }).click();
  await expect(page.getByRole("button", { name: "接收通知", exact: true })).toBeVisible();
  expect(edits).toEqual([
    { session: "signed-in", repository: 19, enabled: true, target: project, automatic: false },
    { session: "signed-in", repository: 19, enabled: true, target: project, automatic: false },
    { session: "signed-in", repository: 19, enabled: false }
  ]);
  await page.getByRole("button", { name: "断开 GitHub" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("本机的 GitHub 凭据");
  await dialog.getByRole("button", { name: "断开 GitHub" }).click();
  await expect(page.getByRole("button", { name: "登录 GitHub" })).toBeVisible();
  await expect(page.locator("#github-settings")).toBeHidden();
  await expect(page.locator("#github-push")).toBeHidden();
  await platform.selectOption("feishu");
  await expect(page.locator("#channel-fields input")).toHaveCount(1);
});
