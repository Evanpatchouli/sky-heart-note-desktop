import "./status.css";
import { subscribeToken, type WebApp } from "../web-auth/api";
import { synchronizeNotificationSession } from "./notification-session";

export function registerPwa(app: WebApp) {
  if (!import.meta.env.PROD) return;

  const status = document.createElement("div");
  status.className = "pwa-status";
  status.hidden = true;
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "pwa-status__refresh";
  status.append(message, refresh);
  document.body.prepend(status);

  let registration: ServiceWorkerRegistration | undefined;
  const initialController = navigator.serviceWorker?.controller;
  let updating = false;
  let updateFailed = false;
  let updateTimeout: number | undefined;

  function controllerChanged() {
    const current = navigator.serviceWorker?.controller;
    return !!initialController && !!current && current !== initialController;
  }

  function renderStatus() {
    let text = "";
    let state = "update";
    const ready = navigator.onLine && !!initialController && (!!registration?.waiting || controllerChanged());
    if (!navigator.onLine) {
      state = "offline";
      text = "网络已断开，恢复后请核对操作结果。";
    } else if (updating) {
      text = "正在更新…";
    } else if (ready) {
      text = updateFailed ? "更新未完成" : "有新版本，请先保存";
    }
    if (message.textContent !== text) message.textContent = text;
    status.dataset.state = state;
    const action = updateFailed ? "重试" : "刷新";
    if (refresh.textContent !== action) refresh.textContent = action;
    status.hidden = !text;
    refresh.hidden = !ready && !updating;
    refresh.disabled = !navigator.onLine || updating;
  }

  function checkForUpdate() {
    renderStatus();
    reportPageVersion();
    if (registration && navigator.onLine) void registration.update().catch(() => {});
  }

  function reportPageVersion() {
    const version = document.querySelector<HTMLMetaElement>('meta[name="sky-club-release"]')?.content;
    if (version) navigator.serviceWorker?.controller?.postMessage({ type: "SKY_CLUB_PAGE_VERSION", version });
  }

  window.addEventListener("offline", renderStatus);
  window.addEventListener("online", checkForUpdate);
  renderStatus();

  if (!("serviceWorker" in navigator)) return;
  function allowRetry() {
    window.clearTimeout(updateTimeout);
    updating = false;
    updateFailed = true;
    renderStatus();
  }

  refresh.addEventListener("click", () => {
    if (updating || !navigator.onLine) return;
    const waiting = registration?.waiting;
    if (!waiting && !controllerChanged()) return;
    if (!waiting) {
      window.location.reload();
      return;
    }
    updating = true;
    updateFailed = false;
    renderStatus();
    updateTimeout = window.setTimeout(allowRetry, 8000);
    try { waiting.postMessage({ type: "SKY_CLUB_ACTIVATE_UPDATE" }); }
    catch { allowRetry(); }
  });
  const updateNotificationSession = () => { void synchronizeNotificationSession(app).catch(() => {}); };
  subscribeToken(app, updateNotificationSession);
  updateNotificationSession();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForUpdate();
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (updating && controllerChanged()) {
      window.clearTimeout(updateTimeout);
      updating = false;
      if (navigator.onLine) window.location.reload();
      else renderStatus();
    } else renderStatus();
  });
  reportPageVersion();
  void navigator.serviceWorker.register("/service-worker.js", { scope: "/", updateViaCache: "none" })
    .then(result => {
      registration = result;
      const watchInstallation = () => result.installing?.addEventListener("statechange", renderStatus);
      result.addEventListener("updatefound", watchInstallation);
      watchInstallation();
      renderStatus();
    })
    .catch(() => {});
}
