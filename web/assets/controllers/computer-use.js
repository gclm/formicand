import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { remoteComputer } from "../ui/remote-computer.js";
import { createVisiblePoll } from "../ui/visible-poll.js";

/** Show the permissions the desktop host can request on this platform. */
export function installComputerUse(native) {
  const section = document.createElement("details");
  section.className = "computer-setting";
  section.hidden = true;
  section.setAttribute("aria-label", ui("窗口访问"));
  // The permissions are asked of the system this window runs on.
  section.dataset.localOnly = "";
  section.innerHTML = ui`<summary class="settings-row"><strong class="settings-row-label">窗口访问</strong><span data-computer-state role="status"></span>${icon("chevron-right")}</summary><div class="computer-setting-content">
    <div class="computer-permission-actions">
      <button class="app-button is-secondary" type="button" data-computer-permission="screenRecording">开启屏幕录制</button>
      <button class="app-button is-secondary" type="button" data-computer-permission="accessibility">开启辅助功能</button>
      <button class="app-button is-secondary" data-computer-share type="button" hidden>选择共享应用或窗口</button>
    </div>
    <p data-computer-shared hidden></p>
    <p data-computer-error role="alert" hidden></p></div>`;
  document.querySelector("#settings-about").before(section);
  const $ = (selector) => section.querySelector(selector);
  const buttons = section.querySelectorAll("[data-computer-permission]");
  const state = $("[data-computer-state]");
  const shareButton = $("[data-computer-share]");
  const shared = $("[data-computer-shared]");
  let permissions,
    generation = 0,
    reading,
    poll,
    watching = false,
    picking = false;
  const pendingPermissions = new Set();

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }
  function error(message = "") {
    const alert = $("[data-computer-error]");
    text(alert, message);
    alert.toggleAttribute("hidden", !message);
    if (message) section.open = true;
  }
  function permissionGranted(permission) {
    return (
      permissions?.available === true &&
      permissions[permission] === true &&
      (permission !== "accessibility" || permissions.postEventAccess !== false)
    );
  }
  function permissionsReady() {
    return permissionGranted("screenRecording") && permissionGranted("accessibility");
  }
  function paint() {
    // A host whose system asks for no permissions (Windows) has nothing to show here.
    section.toggleAttribute("hidden", !permissions || permissions.requestablePermissions?.length === 0);
    if (section.hidden) return;
    for (const button of buttons) {
      const permission = button.dataset.computerPermission;
      button.toggleAttribute("hidden", permissions.requestablePermissions?.includes(permission) === false);
      const label =
        permission === "screenRecording"
          ? { enabled: ui("屏幕录制已开启"), pending: ui("正在申请屏幕录制…"), idle: ui("开启屏幕录制") }
          : { enabled: ui("辅助功能已开启"), pending: ui("正在申请辅助功能…"), idle: ui("开启辅助功能") };
      const granted = permissionGranted(permission);
      const pending = pendingPermissions.has(permission);
      button.toggleAttribute("disabled", button.hidden || granted || pending);
      text(button, granted ? label.enabled : pending ? label.pending : label.idle);
      if (button.getAttribute("aria-busy") !== String(pending))
        button.setAttribute("aria-busy", String(pending));
    }
    const hostReason = () => (permissions.reason ? ui(permissions.reason) : undefined);
    text(
      state,
      !permissions.available
        ? (hostReason() ?? ui("当前电脑操作不可用"))
        : !permissionsReady()
          ? ui("请先开启屏幕录制和辅助功能")
          : permissions.controlAvailable === false
            ? (hostReason() ?? ui("桌面暂不可操作"))
            : ui("已开启")
    );
    shareButton.toggleAttribute("hidden", !permissions.sharingPickerAvailable || !permissionsReady());
    shareButton.toggleAttribute("disabled", shareButton.hidden || picking);
    shared.toggleAttribute("hidden", shareButton.hidden || !permissions.sharedTargetCount);
    text(shared, shared.hidden ? "" : `${ui("已共享目标数")}: ${permissions.sharedTargetCount}`);
  }
  function stopPolling() {
    poll?.dispose();
    poll = undefined;
  }
  // Only General shows this computer's permissions. A late reply from a
  // section we left must not start its timer again.
  function syncPolling() {
    if (!watching || remoteComputer() || section.hidden || permissionsReady()) return stopPolling();
    poll ??= createVisiblePoll({
      intervalMs: 1000,
      async run() {
        if (remoteComputer()) return stopPolling();
        const version = generation;
        try {
          await refreshPermissions();
          // eslint-disable-next-line no-restricted-syntax -- show the connection notice and retry on the next visible tick
        } catch {
          if (version === generation) error(ui("连接中断，无法读取执行主机权限"));
        }
      }
    });
  }
  async function refreshPermissions(afterChange = false) {
    // Focus and visibility can return together. Only an explicit change
    // needs a newer status than the read already in flight.
    if (!afterChange && reading) return reading;
    const request = native({ operation: "status" });
    reading = request;
    try {
      const status = await request;
      if (reading !== request) return;
      permissions = status;
      paint();
      syncPolling();
    } finally {
      if (reading === request) reading = undefined;
    }
  }
  async function refresh() {
    if (remoteComputer()) return;
    const version = generation;
    try {
      await refreshPermissions();
      if (version === generation) error();
      // eslint-disable-next-line no-restricted-syntax -- the host may still be starting when the panel opens; the error state is painted and the next open retries the read
    } catch {
      if (version === generation) error(ui("连接中断，无法读取执行主机权限"));
    }
  }
  async function requestPermission(permission) {
    if (pendingPermissions.has(permission) || permissionGranted(permission)) return;
    const version = generation;
    pendingPermissions.add(permission);
    error();
    paint();
    try {
      const result = await native({ operation: "permissions", permission });
      if (version !== generation || result?.cancelled) return;
      await refreshPermissions(true);
    } catch (reason) {
      if (version === generation) error(reason.message);
    } finally {
      pendingPermissions.delete(permission);
      paint();
      syncPolling();
    }
  }
  $("[data-computer-share]").addEventListener("click", async () => {
    if (picking) return;
    picking = true;
    error();
    paint();
    try {
      await native({ operation: "share" });
      await refreshPermissions(true);
    } catch (reason) {
      error(reason.message);
    } finally {
      picking = false;
      paint();
    }
  });
  for (const button of buttons)
    button.addEventListener("click", () => void requestPermission(button.dataset.computerPermission));
  const refreshOnReturn = () => {
    if (watching && !document.hidden) void refresh();
  };
  window.addEventListener("focus", refreshOnReturn);
  document.addEventListener("visibilitychange", () => {
    if (!poll) refreshOnReturn();
  });
  window.addEventListener("pagehide", () => {
    generation++;
    reading = undefined;
  });
  paint();
  return {
    refresh,
    watch() {
      watching = true;
      refreshOnReturn();
      return () => {
        watching = false;
        stopPolling();
      };
    },
    reset() {
      generation++;
      reading = undefined;
      permissions = undefined;
      pendingPermissions.clear();
      stopPolling();
      error();
      paint();
    }
  };
}
