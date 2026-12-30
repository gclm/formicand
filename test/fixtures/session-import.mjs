import { DatabaseSync } from "node:sqlite";
import { join, dirname } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { randomUUID } from "node:crypto";
export function seed(home, cwd, options = {}) {
  const id = options.id ?? randomUUID(),
    provider = options.provider ?? "codex",
    date = options.date ?? "2026-12-30T06:10:00.000Z",
    queue = options.messages ?? [
      "离线地图缓存更新策略",
      "先显示本地图块，再核对版本号。",
      "下载到一半断网呢？",
      "校验通过后再替换旧版本。"
    ];
  const stamp = (i) => new Date(Date.parse(date) + i * 1000).toISOString();
  function write(name, records) {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true });
    const text = records.map((value) => JSON.stringify(value)).join("\n") + "\n";
    writeFileSync(path, name.endsWith(".zst") ? zstdCompressSync(text) : text);
  }
  if (provider === "codex") {
    const stampPart = date.slice(0, 19).replaceAll(":", "-");
    write(
      ".codex/" +
        (options.archive ? "archived_sessions" : "sessions/" + date.slice(0, 10).replaceAll("-", "/")) +
        "/rollout-" +
        stampPart +
        "-" +
        id +
        ".jsonl" +
        (options.zstd ? ".zst" : ""),
      [
        {
          type: "session_meta",
          timestamp: date,
          payload: {
            id,
            timestamp: date,
            cwd,
            originator: "codex_cli_rs",
            source: "cli",
            cli_version: "0.180.0",
            model_provider: "openai"
          }
        },
        ...queue.flatMap((text, i) => [
          {
            type: "response_item",
            timestamp: stamp(i + 1),
            payload: {
              type: "message",
              role: i % 2 ? "assistant" : "user",
              content: [{ type: i % 2 ? "output_text" : "input_text", text }]
            }
          },
          {
            type: "event_msg",
            timestamp: stamp(i + 1),
            payload: { type: i % 2 ? "agent_message" : "user_message", message: text }
          }
        ])
      ]
    );
  } else if (provider === "claude") {
    let parentUuid = null;
    write(
      ".claude/projects/" + cwd.replace(/[^a-zA-Z0-9]/gu, "-") + "/" + id + ".jsonl",
      queue.map((text, i) => {
        const role = i % 2 ? "assistant" : "user",
          uuid = randomUUID(),
          data = {
            type: role,
            cwd,
            sessionId: id,
            timestamp: stamp(i),
            parentUuid,
            uuid,
            version: "2.1.0",
            isSidechain: false,
            message: {
              role,
              content: [{ type: "text", text }],
              ...(i % 2
                ? { model: "claude-opus-4-7", type: "message", id: "msg_" + uuid, stop_reason: "end_turn" }
                : {})
            }
          };
        parentUuid = uuid;
        return data;
      })
    );
  } else {
    const root = ".gemini/antigravity-cli";
    write(
      root +
        "/brain/" +
        id +
        "/.system_generated/logs/" +
        (options.short ? "transcript" : "transcript_full") +
        ".jsonl",
      queue.map((text, i) => ({
        step_index: i,
        type: i % 2 ? "PLANNER_RESPONSE" : "USER_INPUT",
        created_at: stamp(i),
        content:
          i % 2
            ? text
            : "<USER_REQUEST>\n" +
              text +
              "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>skip me</ADDITIONAL_METADATA>"
      }))
    );
    const db = new DatabaseSync(join(home, root, "conversation_summaries.db"));
    db.exec(
      "CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT)"
    );
    db.prepare("INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?, ?)").run(
      id,
      queue[0],
      queue.length,
      date,
      JSON.stringify([pathToFileURL(cwd).href])
    );
    db.close();
  }
  return provider + ":" + id;
}

export function isolatedOmniEnv(home) {
  return {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    ANTIGRAVITY_CLI_HOME: join(home, ".gemini", "antigravity-cli")
  };
}
