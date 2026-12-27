// Only local, bundled clips. Text, locale and remote event values never become URLs.
const clips = new Map([
  ["reply", "dew"],
  ["external", "maple"],
  ["approval", "mist"],
  ["done", "skip"],
  ["question", "glint"],
  ["failed", "dusk"]
]);

/** The workspace streams task changes, while Queen polls the same node every
 * five seconds. Match one report from each side even across computer switches.
 * An observed but deliberately quiet result also consumes its counterpart. */
export function createTaskSoundReceipts(now = Date.now) {
  const recent = new Map();
  return (source, computer, taskId, reason) => {
    const key = JSON.stringify([computer, taskId, reason]);
    const prior = recent.get(key);
    recent.delete(key);
    const at = now();
    if (prior && prior.source !== source && at - prior.at < 30_000) return false;
    recent.set(key, { source, at });
    if (recent.size > 256) recent.delete(recent.keys().next().value);
    return true;
  };
}

/** One player for workspace and Queen. A burst of events must not pile up sounds. */
export function createNotificationSounds({
  enabled = () => window.formicandPreferences.sounds(),
  audio = (url) => new Audio(url),
  notify
} = {}) {
  let playing;
  async function play(reason) {
    const clip = clips.get(reason);
    if (!clip || !enabled() || playing) return;
    let next;
    const release = () => {
      if (playing === next) playing = undefined;
    };
    try {
      next = audio(`/assets/sounds/${clip}.mp3`);
      next.volume = 0.75;
      next.onended = next.onpause = next.onerror = release;
      playing = next;
      await next.play();
    } catch (error) {
      release();
      console.warn("[formicand] 无法播放消息提示音", error);
    }
  }
  return {
    play,
    // The host decides whether this is a new notice for the right computer.
    // Neither a rejected nor a duplicate notice should make a sound.
    notify:
      notify &&
      (async ({ sound, ...notice }) => {
        const shown = await notify(notice);
        if (shown) void play(sound);
        return shown;
      })
  };
}
