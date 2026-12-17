import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser
  .contexts()[0]
  .pages()
  .find((p) => p.url().startsWith("http://localhost:1420/"));
assert(page, "Start the development app on a dedicated WebView2 desktop");
page.setDefaultTimeout(8000);
const cdp = await page.context().newCDPSession(page);
const button = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => button(name).click();
const requests = [];
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (request.url().includes("/practice/questions/")) requests.push(request.url());
});

async function waitForQuestion(n) {
  await page
    .locator(".position")
    .filter({ hasText: `Question ${n} of` })
    .waitFor();
  await page.locator(".question h1").waitFor();
}

async function go(n) {
  await click("Questions");
  await page
    .locator(".question-grid button")
    .nth(n - 1)
    .click();
  await waitForQuestion(n);
}

async function walk() {
  await button("Open Exam Platform in Browser").waitFor();
  await click("Open settings");
  await click("Practice exam");
  await button("Start practice").waitFor();
  assert.equal(requests.length, 0);
  await click("Start practice");
  for (let n = 1; n <= 68; n++) {
    if (n > 1) await click("Next");
    await waitForQuestion(n);
    for (const width of [360, 800, 1280]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 720,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const fits = await page.evaluate(() => {
        const scroll = document.querySelector(".exam-scroll");
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          scroll.scrollWidth <= scroll.clientWidth + 1
        );
      });
      assert(fits, `Question ${n} overflow at ${width}px`);
    }
    const field = page
      .locator(
        ".question input:not([type]), .question textarea, .question select, .question label.option, .question .ordering button:not([aria-disabled=true])",
      )
      .first();
    if (await field.count()) {
      const tag = await field.evaluate((e) => e.tagName);
      if (tag === "SELECT") await field.selectOption({ index: 1 });
      else if (tag === "LABEL" || tag === "BUTTON") await field.click();
      else await field.fill("test");
    }
  }
  assert.equal(requests.length, 68);
  assert.equal(new Set(requests).size, 68);
  await go(1);
  assert.equal(await page.locator(".question :checked").count(), 1);
  await go(42);
  assert.equal(await page.locator(".question textarea").inputValue(), "test");
}

async function audio() {
  await page.evaluate(() => {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    oscillator.start();
    window.tracks = [];
    window.mic = "pending";
    const original = navigator.mediaDevices.getUserMedia;
    window.restoreMic = async () => {
      navigator.mediaDevices.getUserMedia = original;
      for (const track of window.tracks) track.stop();
      await context.close();
    };
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.mic === "denied") throw new DOMException("Denied", "NotAllowedError");
      if (window.mic === "pending")
        await new Promise((resolve) => {
          window.grant = resolve;
        });
      await context.resume();
      const destination = context.createMediaStreamDestination();
      oscillator.connect(destination);
      window.tracks.push(...destination.stream.getTracks());
      return destination.stream;
    };
  });
  await go(34);
  await page.evaluate(() => {
    const audio = document.querySelector(".player audio");
    const play = audio.play.bind(audio);
    audio.play = () => {
      audio.play = play;
      return Promise.reject(new DOMException("Playback blocked", "NotAllowedError"));
    };
  });
  await click("Play Sentence 1");
  await page.getByText("Press Play again to start audio.").waitFor();
  await click("Play Sentence 1");
  await page.waitForFunction(() => document.querySelector("audio").currentTime > 0);
  assert(await button("Play Sentence 2").isDisabled());
  await page.evaluate(() => {
    window.oldClip = document.querySelector("audio");
  });
  await click("Next");
  await click("Leave question");
  await page.waitForFunction(() => window.oldClip.paused && !window.oldClip.hasAttribute("src"));
  await click("Previous");
  await page.getByText("1 play left", { exact: true }).waitFor();
  await click("Play Sentence 1");
  await button("Play Sentence 1").waitFor();
  assert(await button("Play Sentence 1").isDisabled());
  assert(await button("Play Sentence 2").isEnabled());

  await go(62);
  await click("Begin");
  await click("Cancel");
  await page.evaluate(() => window.grant());
  await page.waitForFunction(
    () => window.tracks.length === 1 && window.tracks[0].readyState === "ended",
  );
  await page.evaluate(() => {
    window.mic = "denied";
  });
  await click("Begin");
  await button("Skip turn").waitFor();
  assert(await button("Next").isEnabled());
  await page.evaluate(() => {
    window.mic = "allowed";
  });
  await click("Play prompt");
  assert(await button("Begin").isDisabled());
  await button("Play prompt").waitFor();
  await click("Begin");
  await button("Stop").waitFor();
  assert(await button("Next").isDisabled());
  assert(await button("Play prompt").isDisabled());
  await page.locator(".take audio").waitFor({ timeout: 14000 });
  await page.waitForFunction(() => document.querySelector(".take audio").readyState >= 2);
  assert(await page.evaluate(() => window.tracks.every((t) => t.readyState === "ended")));
  await page.locator(".take audio").evaluate((audio) => audio.play());
  await click("Next");
  await waitForQuestion(63);

  await go(67);
  await click("Begin");
  const recorder = page.locator(".recorder");
  await recorder.getByText("Recording starts in", { exact: true }).waitFor();
  assert.match(await recorder.getByRole("timer").innerText(), /^\d+s$/);
  await recorder.getByText("Recording", { exact: true }).waitFor();
  assert.match(await recorder.getByRole("timer").innerText(), /^\d+:\d{2} left$/);
  await page.waitForTimeout(800);
  await click("Stop");
  await button("Continue").waitFor({ timeout: 3000 });
  assert(await page.evaluate(() => window.tracks.every((t) => t.readyState === "ended")));
  await click("Continue");
  await go(62);
  await page.locator(".take audio").waitFor();
  await go(67);
  await page.getByText("Turn 2 of 2").waitFor();
}

async function failureAndExpiry() {
  await page.evaluate(async () => {
    const source = performance
      .getEntriesByType("resource")
      .find((entry) => new URL(entry.name).pathname === "/frontend/exam/api.ts");
    const { ExamApi } = await import(source.name);
    const { save, record } = ExamApi.prototype;
    const fail = async () => {
      throw new Error("Offline");
    };
    ExamApi.prototype.save = fail;
    window.failRecording = () => {
      ExamApi.prototype.record = fail;
    };
    window.restoreApi = () => Object.assign(ExamApi.prototype, { save, record });
  });
  await click("Open settings");
  await click("Practice exam");
  await click("Start practice");
  await waitForQuestion(1);
  await page.locator("label.option").first().click();
  await click("Questions");
  await click("Finish practice…");
  await click("Finish practice");
  await page.getByText("Answer not saved. Try again.").waitFor();
  await click("Questions");
  await expire();
  await page.keyboard.press("Escape");
  assert.equal(await button("Questions").count(), 0);
  await click("Finish practice");
  await click("Discard unsaved changes");
  await click("Finish practice");
  await page.getByText("0 of 68 answered").waitFor();
  await click("Done");

  await page.evaluate(() => {
    window.restoreApi();
    window.failRecording();
  });
  await click("Open settings");
  await click("Practice exam");
  await click("Start practice");
  await go(62);
  await click("Begin");
  await button("Stop").waitFor();
  await page.waitForTimeout(800);
  await expire(false);
  await button("Retry save").waitFor();
  await click("Discard answer");
  await page.getByText("Time’s up").waitFor();
  await click("Finish practice");
  await page.getByText("0 of 68 answered").waitFor();
  await click("Done");
}

async function expire(wait = true) {
  await page.evaluate(() => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + 91 * 60 * 1000;
  });
  if (wait) await page.getByText("Time’s up").waitFor();
  else await page.getByText("Could not save this turn.").waitFor();
  await page.evaluate(() => {
    delete performance.now;
  });
}

try {
  await walk();
  await audio();
  await click("Questions");
  await click("Finish practice…");
  await click("Finish practice");
  await click("Done");
  await button("Open Exam Platform in Browser").waitFor();
  await failureAndExpiry();
  assert.deepEqual(errors, []);
  console.log("Practice walkthrough passed");
} finally {
  await page.evaluate(() => {
    delete performance.now;
    window.restoreApi?.();
    return window.restoreMic?.();
  });
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await browser.close();
}
