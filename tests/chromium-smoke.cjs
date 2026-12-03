const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs/promises");

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "tab-history-"));
  let context;
  try {
    const extension = path.resolve(process.argv[2] || ".");
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension]
    });
    const worker = context.serviceWorkers().find(w => w.url().endsWith("/background.js")) ||
      await context.waitForEvent("serviceworker", { timeout: 30000 });
    const result = await worker.evaluate(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = async (predicate, description) => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          if (await predicate()) return;
          await sleep(50);
        }
        throw new Error("Timed out: " + description);
      };
      const history = async () => (await chrome.storage.local.get("tabsHistory")).tabsHistory?.tabsHistory || [];
      const control = await chrome.tabs.create({ active: true, url: "about:blank" });
      await until(async () => (await history()).includes(control.id), "control activation persisted");
      const originalGet = chrome.windows.get.bind(chrome.windows);
      let checks = 0;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      chrome.windows.get = async (...args) => {
        checks++;
        await gate;
        return originalGet(...args);
      };
      let target;
      try {
        target = await chrome.tabs.create({ active: true, url: "about:blank" });
        await until(() => checks > 0, "target activation entered window check");
        await chrome.tabs.remove(target.id);
        await sleep(250);
      } finally {
        release();
        chrome.windows.get = originalGet;
      }
      await sleep(1000);
      return { target: target.id, control: control.id, history: await history(), checks };
    });
    console.log(JSON.stringify(result));
    assert.ok(result.checks > 0);
    assert.ok(result.history.includes(result.control), "live control tab stays in history");
    assert.ok(!result.history.includes(result.target), "closed tab must not reappear in history");
    console.log("Real Chromium extension race regression passed");
  } finally {
    if (context) await context.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
