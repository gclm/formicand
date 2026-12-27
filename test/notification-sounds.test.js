import assert from "node:assert/strict";
import { test } from "node:test";
import { createDesktopNotifications } from "../desktop/notifications.cjs";
import { settledNotice } from "../dist/agent/conversations.js";
import { createTurns } from "../web/assets/controllers/personal-agent-view.js";
import {
  createNotificationSounds,
  createTaskSoundReceipts
} from "../web/assets/controllers/notification-sounds.js";
import { queenTurnSound, queenWorkSound } from "../web/assets/controllers/queen-notifications.js";

test("only accepted desktop notices play, and muting keeps the notice and its receipt", async () => {
  const shown = [];
  const host = createDesktopNotifications({
    getBackendId: () => "here",
    supported: () => true,
    show: (value) => shown.push(value)
  });
  const clips = [];
  let enabled = true;
  const sounds = createNotificationSounds({
    enabled: () => enabled,
    notify: host.notify,
    audio: (url) => ({
      play() {
        clips.push(url);
        this.onended();
      }
    })
  });
  const done = { backendId: "here", completionId: "one", title: "完成", body: "整理文件", sound: "done" };
  assert.equal(await sounds.notify({ ...done, backendId: "wrong" }), false);
  assert.equal(await sounds.notify(done), true);
  assert.equal(await sounds.notify(done), false);
  enabled = false;
  const failed = { ...done, completionId: "two", sound: "failed" };
  assert.equal(await sounds.notify(failed), true);
  enabled = true;
  assert.equal(await sounds.notify(failed), false);
  assert.equal(shown.length, 2);
  assert.deepEqual(clips, ["/assets/sounds/skip.mp3"]);
});

test("bursts cannot overlap, arbitrary URLs never play and a failed player releases the next cue", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const players = [];
  const sounds = createNotificationSounds({
    enabled: () => true,
    audio(url) {
      const player = {
        url,
        async play() {
          if (players.length === 1) throw new Error("playback denied");
        }
      };
      players.push(player);
      return player;
    }
  });
  await sounds.play("https://example.invalid/track.mp3");
  await sounds.play("reply");
  assert.equal(warnings.mock.callCount(), 1);
  await sounds.play("question");
  await sounds.play("external");
  players.at(-1).onerror();
  await sounds.play("failed");
  assert.deepEqual(
    players.map((audio) => audio.url),
    ["/assets/sounds/dew.mp3", "/assets/sounds/glint.mp3", "/assets/sounds/dusk.mp3"]
  );
});

test("Queen alerts for fresh questions and results, ignoring progress and repeated updates", () => {
  const work = { id: "work", runId: "1", state: "working" };
  const ask = { ...work, state: "asking", questions: [{ id: "one" }] };
  assert.equal(queenWorkSound(undefined, work), undefined);
  assert.equal(queenWorkSound(work, ask), "question");
  assert.equal(queenWorkSound(ask, { ...ask, updatedAt: "later" }), undefined);
  assert.equal(queenWorkSound(ask, { ...ask, questions: [{ id: "two" }] }), "question");
  const done = { ...work, state: "done" };
  assert.equal(queenWorkSound(ask, done), "done");
  assert.equal(queenWorkSound(done, { ...done, runId: "2" }), "done");
  assert.equal(queenWorkSound(done, { ...done, state: "undelivered" }), "failed");
});

test("a delayed report of the same result on either stream stays quiet across computer switches", () => {
  let now = 0;
  const claim = createTaskSoundReceipts(() => now);
  assert.ok(claim("workspace", "office", "a", "question"));
  assert.ok(claim("workspace", "office", "a", "done"));
  now += 5000;
  assert.ok(claim("queen", "home", "a", "done"));
  assert.ok(!claim("queen", "office", "a", "done"));
  assert.ok(!claim("workspace", "home", "a", "done"));
  assert.ok(claim("queen", "office", "a", "done"));
  assert.ok(!claim("workspace", "office", "a", "done"));
  now += 60000;
  assert.ok(claim("queen", "office", "a", "question"));
});

test("the live topic and other topics agree on retries, empty replies, stops and node reports", () => {
  const owner = { type: "message", source: { from: "owner" } };
  const error = { type: "error", message: "offline" };
  const retry = { type: "retry" };
  const recovered = { type: "activity", record: { type: "auto_retry_end", success: true } };
  const reply = (text) => ({
    type: "activity",
    record: { type: "message_end", message: { content: [{ type: "text", text }] } }
  });
  const check = (events, expected, stopped = false) => {
    const history = [...events, { type: "settled", stopped }].map((event, seq) => ({
      ...event,
      seq: seq + 1,
      id: "t"
    }));
    const turns = createTurns();
    for (const event of history) turns.apply(event);
    assert.equal(queenTurnSound(turns.turns.get("t")), expected);
    assert.equal(settledNotice(history, history.at(-1)), expected);
  };
  check([owner, reply("办妥")], "reply");
  check([owner, reply("开始整理"), reply("  ")], undefined);
  check([owner, reply("中断")], undefined, true);
  check([{ ...owner, source: { from: "node" } }, reply("汇报")], undefined);
  check([owner, error, reply("办妥"), recovered], "reply");
  check([owner, error, recovered, error], "failed");
  check([owner, reply("开始"), error, retry], undefined);
  check([owner, error, retry, reply("办妥")], "reply");
});
