import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Clutter from "gi://Clutter";
import Cogl from "gi://Cogl";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as Shell from "gi://Shell";
import {Extension} from "resource:///org/gnome/shell/extensions/extension.js";

const IFACE_XML = `
<node>
  <interface name="org.gnome.Wpcore.Wallpaper">
    <method name="SetVideo">
      <arg type="s" name="path" direction="in"/>
    </method>
    <method name="SetVideoWithScale">
      <arg type="s" name="path" direction="in"/>
      <arg type="s" name="scaleMode" direction="in"/>
    </method>
    <method name="SetScaleMode">
      <arg type="s" name="scaleMode" direction="in"/>
    </method>
    <method name="SetSpeed">
      <arg type="d" name="speed" direction="in"/>
    </method>
    <method name="SetHwdec">
      <arg type="s" name="hwdec" direction="in"/>
    </method>
    <method name="SetMonitors">
      <arg type="s" name="indices" direction="in"/>
    </method>
    <method name="SetManagerBlur">
      <arg type="b" name="enabled" direction="in"/>
      <arg type="i" name="radius" direction="in"/>
    </method>
    <method name="StopVideo"/>
    <method name="GetStatus">
      <arg type="s" name="status" direction="out"/>
    </method>
  </interface>
</node>`;

const SCALE_MODES = ["fill", "fit", "stretch", "center", "tile"];
const DEFAULT_SCALE_MODE = "fill";
const DEFAULT_SPEED = 1.0;
const MIN_SPEED = 0.5;
const MAX_SPEED = 2.0;
const DEFAULT_HWDEC = "auto-safe";
const HWDEC_MODES = ["auto-safe", "vaapi", "nvdec", "no"];
const BLACKOUT_REVEAL_MS = 120;
const IPC_TIMEOUT_MS = 5000;

function normalizeScaleMode(mode) {
  return SCALE_MODES.includes(mode) ? mode : DEFAULT_SCALE_MODE;
}

function normalizeSpeed(value) {
  const speed = Number(value);
  if (!Number.isFinite(speed)) return DEFAULT_SPEED;
  return Math.round(Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed)) * 10) / 10;
}

function normalizeHwdec(value) {
  const mode = String(value || "").trim();
  return HWDEC_MODES.includes(mode) ? mode : DEFAULT_HWDEC;
}

function parseMonitorIndices(value) {
  if (Array.isArray(value)) return value.map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  return String(value || "")
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

/**
 * Mesma ideia usada por players de wallpaper no GNOME: calcular a transformação
 * uma única vez, na janela do player, e aplicá-la em cada monitor.
 */
function getScale(mode, sourceW, sourceH, targetW, targetH) {
  const sx = targetW / sourceW;
  const sy = targetH / sourceH;
  switch (mode) {
    case "stretch":
      return [sx, sy];
    case "fit": {
      const s = Math.min(sx, sy);
      return [s, s];
    }
    case "center":
    case "tile":
      return [1, 1];
    default: { // fill / cover: mantém proporção e recorta o excedente
      const s = Math.max(sx, sy);
      return [s, s];
    }
  }
}

function applyScaling(actor, mode, sourceW, sourceH, monitor) {
  actor.set_size(sourceW, sourceH);
  const [scaleX, scaleY] = getScale(mode, sourceW, sourceH, monitor.width, monitor.height);
  const offsetX = Math.round((monitor.width - sourceW * scaleX) / 2);
  const offsetY = Math.round((monitor.height - sourceH * scaleY) / 2);
  actor.set_scale(scaleX, scaleY);
  actor.set_position(monitor.x + offsetX, monitor.y + offsetY);
  actor.set_clip_to_allocation(false);
  actor.set_clip(
    -offsetX / scaleX,
    -offsetY / scaleY,
    monitor.width / scaleX,
    monitor.height / scaleY
  );
}

function getRenderSize(mode, sourceW, sourceH, monitors) {
  let neededW = 0;
  let neededH = 0;
  for (const monitor of monitors) {
    const ratio = monitor.geometry_scale || 1;
    const [sx, sy] = getScale(mode, sourceW, sourceH, monitor.width * ratio, monitor.height * ratio);
    neededW = Math.max(neededW, sourceW * sx);
    neededH = Math.max(neededH, sourceH * sy);
  }
  const ceil = (value) => Math.ceil(value - 1e-6);
  return [
    Math.max(1, Math.min(sourceW, ceil(neededW || sourceW))),
    Math.max(1, Math.min(sourceH, ceil(neededH || sourceH)))
  ];
}

export default class WpcoreVideoExtension extends Extension {
  enable() {
    this._dbusId = null;
    this._impl = null;
    this._mpv = null;
    this._mpvPid = null;
    this._socketPath = null;
    this._ipcConnection = null;
    this._ipcIn = null;
    this._ipcOut = null;
    this._requestId = 0;
    this._ipcTimerId = null;
    this._ipcTimeoutId = null;
    this._revealTimerId = null;
    this._resizeTimerId = null;
    this._mapId = null;
    this._window = null;
    this._windowActor = null;
    this._actorAlive = false;
    this._lastError = null;
    this._wrappers = [];
    this._blackouts = [];
    this._renderW = 0;
    this._renderH = 0;
    this._sourceW = 0;
    this._sourceH = 0;
    this._videoPath = null;
    this._scaleMode = this._loadScaleMode();
    this._speed = this._loadSpeed();
    this._hwdec = this._loadHwdec();
    this._monitorIndices = this._loadMonitors();
    this._waitingFirstFrame = false;

    // Blur de fundo da janela do Wallpcore Manager (vidro fosco).
    this._managerWindows = new Map();
    this._managerBlur = false;
    this._managerBlurRadius = 32;
    this._managerMapId = null;
    this._managerMonitor = null;
    this._managerMonitorId = 0;
    this._managerConfigTimerId = 0;
    this._loadManagerConfig();
    this._startManagerBlurWatch();

    const nodeInfo = Gio.DBusNodeInfo.new_for_xml(IFACE_XML);
    this._impl = Gio.DBusExportedObject.wrapJSObject(nodeInfo.interfaces[0], this);
    this._impl.export(Gio.DBus.session, "/org/gnome/Wpcore/Wallpaper");

    this._dbusId = Gio.bus_own_name_on_connection(
      Gio.DBus.session,
      "org.gnome.Wpcore.Wallpaper",
      Gio.BusNameOwnerFlags.NONE,
      null,
      null
    );
  }

  // ---------- preferências ----------

  _statePath() {
    return GLib.build_filenamev([
      GLib.get_user_data_dir(),
      "wpcore",
      "video-support",
      "state.json"
    ]);
  }

  _readState() {
    try {
      const [ok, contents] = GLib.file_get_contents(this._statePath());
      if (ok) return JSON.parse(new TextDecoder().decode(contents)) || {};
    } catch (e) {
      // Primeira execução ou arquivo ainda não criado.
    }
    return {};
  }

  _saveState() {
    try {
      const dir = GLib.path_get_dirname(this._statePath());
      GLib.mkdir_with_parents(dir, 0o700);
      GLib.file_set_contents(
        this._statePath(),
        JSON.stringify({
          scaleMode: this._scaleMode,
          speed: this._speed,
          hwdec: this._hwdec,
          monitors: this._monitorIndices
        })
      );
    } catch (e) {
      log("wpcore: nao foi possivel salvar as preferencias: " + e.message);
    }
  }

  _loadScaleMode() {
    return normalizeScaleMode(this._readState().scaleMode);
  }

  _loadSpeed() {
    return normalizeSpeed(this._readState().speed);
  }

  _loadHwdec() {
    return normalizeHwdec(this._readState().hwdec);
  }

  _loadMonitors() {
    return parseMonitorIndices(this._readState().monitors);
  }

  SetHwdec(hwdec) {
    this._hwdec = normalizeHwdec(hwdec);
    this._saveState();
    if (this._mpv) {
      // hwdec só é lido na abertura do arquivo: reinicia o mesmo vídeo.
      this._sendIpc("set_property", "hwdec", this._hwdec);
      this._sendIpc("stop");
      this._sendIpc("loadfile", this._videoPath);
    }
  }

  SetMonitors(indices) {
    this._monitorIndices = parseMonitorIndices(indices);
    this._saveState();
    if (this._windowActor) {
      this._destroyRenderers();
      this._buildRenderers();
    }
  }

  SetManagerBlur(enabled, radius) {
    this._managerBlur = Boolean(enabled);
    const r = Number(radius);
    if (Number.isFinite(r) && r > 0)
      this._managerBlurRadius = Math.max(8, Math.min(96, Math.round(r)));
    this._refreshManagerBlur(true);
  }

  SetScaleMode(mode) {
    this._scaleMode = normalizeScaleMode(mode);
    this._saveState();
    this._reapplyScaling();
  }

  SetSpeed(speed) {
    this._speed = normalizeSpeed(speed);
    this._saveState();
    // Sem vídeo ativo o valor fica salvo e é aplicado no próximo mpv.
    if (this._mpv) this._sendIpc("set_property", "speed", String(this._speed));
  }

  // ---------- API D-Bus ----------

  GetStatus() {
    return JSON.stringify({
      version: 9,
      managerBlur: Boolean(this._managerBlur),
      path: this._videoPath,
      playing: Boolean(this._mpv),
      error: this._lastError,
      scaleMode: this._scaleMode,
      speed: this._speed,
      sourceWidth: this._sourceW,
      sourceHeight: this._sourceH,
      renderWidth: this._renderW,
      renderHeight: this._renderH,
      monitors: this._wrappers.length
    });
  }

  SetVideo(path) {
    this.SetVideoWithScale(path, this._scaleMode);
  }

  SetVideoWithScale(path, mode) {
    this.SetScaleMode(mode);
    if (!path || !GLib.file_test(path, GLib.FileTest.EXISTS)) {
      log("wpcore: arquivo de video inexistente: " + path);
      return;
    }

    if (this._mpv) {
      if (this._videoPath === path) {
        // Já está tocando este arquivo: apenas reaplica a escala.
        this._reapplyScaling();
        return;
      }
      this._switchVideo(path);
      return;
    }
    this._startVideo(path);
  }

  StopVideo() {
    this._clearTimers();

    if (this._ipcConnection) {
      try { this._ipcConnection.close(null); } catch (e) {}
      this._ipcConnection = null;
      this._ipcIn = null;
      this._ipcOut = null;
    }

    this._destroyRenderers();

    if (this._mpv) {
      const proc = this._mpv;
      this._mpv = null;
      this._mpvPid = null;
      try { proc.force_exit(); } catch (e) {}
    }
    this._mpvPid = null;

    // A janela do mpv está sendo encerrada junto com o processo: não tentar
    // reposicionar/reparentar o ator (ele pode já estar descartado pelo
    // Mutter, o que derrubava o gnome-shell em SIGSEGV). Apenas soltamos as
    // referências e desconectamos os sinais.
    this._forgetWindow();

    if (this._socketPath) {
      try {
        Gio.File.new_for_path(this._socketPath).delete(null);
      } catch (e) {}
      this._socketPath = null;
    }

    this._videoPath = null;
    this._sourceW = 0;
    this._sourceH = 0;
    this._renderW = 0;
    this._renderH = 0;
    this._waitingFirstFrame = false;
  }

  // ---------- blur da janela do gerenciador (vidro fosco) ----------

  _managerConfigPath() {
    return GLib.build_filenamev([
      GLib.get_user_data_dir(),
      "wpcore",
      "video-support",
      "manager.json"
    ]);
  }

  _loadManagerConfig() {
    let data = {};
    try {
      const [ok, contents] = GLib.file_get_contents(this._managerConfigPath());
      if (ok) data = JSON.parse(new TextDecoder().decode(contents)) || {};
    } catch (e) {
      // Sem arquivo: blur desativado por padrão.
    }
    this._managerBlur = data.transparent === true && data.blur === true;
    const radius = Number(data.radius);
    this._managerBlurRadius = Number.isFinite(radius)
      ? Math.max(8, Math.min(96, Math.round(radius)))
      : 32;
    this._refreshManagerBlur(true);
  }

  _startManagerBlurWatch() {
    if (!this._managerMapId) {
      this._managerMapId = global.window_manager.connect("map", (_wm, actor) => {
        try {
          const metaWindow = actor.get_meta_window();
          if (metaWindow) this._onManagerWindowMapped(metaWindow, actor);
        } catch (e) {}
      });
    }
    try {
      for (const actor of global.get_window_actors()) {
        const metaWindow = actor.get_meta_window();
        if (metaWindow) this._onManagerWindowMapped(metaWindow, actor);
      }
    } catch (e) {}

    try {
      const dir = GLib.build_filenamev([
        GLib.get_user_data_dir(),
        "wpcore",
        "video-support"
      ]);
      const monitor = Gio.File.new_for_path(dir).monitor_directory(Gio.FileMonitorFlags.NONE, null);
      this._managerMonitor = monitor;
      this._managerMonitorId = monitor.connect("changed", () => {
        if (this._managerConfigTimerId) return;
        this._managerConfigTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
          this._managerConfigTimerId = 0;
          this._loadManagerConfig();
          return GLib.SOURCE_REMOVE;
        });
      });
    } catch (e) {
      // Sem monitor de arquivo: o D-Bus SetManagerBlur ainda aplica em tempo real.
    }
  }

  _isManagerWindow(metaWindow) {
    if (!metaWindow) return false;
    try {
      const title = String(metaWindow.get_title() || "");
      if (title.toLowerCase().includes("wallpcore manager")) return true;
      const wmClass = String(metaWindow.get_wm_class() || "");
      let appId = "";
      try { appId = String(metaWindow.get_gtk_application_id() || ""); } catch (e) {}
      const hay = (wmClass + " " + appId).toLowerCase();
      return hay.includes("wallpcore-manager") || hay.includes("com.wallpcore.manager");
    } catch (e) {
      return false;
    }
  }

  _onManagerWindowMapped(metaWindow, actor) {
    if (!this._isManagerWindow(metaWindow)) return;
    if (!actor) {
      try { actor = metaWindow.get_compositor_private(); } catch (e) { actor = null; }
    }
    if (!actor) return;
    if (this._managerWindows.has(metaWindow)) {
      this._applyManagerWindow(metaWindow);
      return;
    }
    const record = {
      metaWindow,
      actor,
      backdrop: null,
      clone: null,
      effect: null,
      alive: true,
      signals: []
    };
    const connect = (obj, signal, fn) => {
      try {
        const id = obj.connect(signal, fn);
        record.signals.push([obj, id]);
      } catch (e) {}
    };
    connect(metaWindow, "size-changed", () => this._syncManagerBackdrop(record));
    connect(metaWindow, "position-changed", () => this._syncManagerBackdrop(record));
    connect(metaWindow, "notify::maximized-horizontally", () => this._syncManagerBackdrop(record));
    connect(metaWindow, "notify::maximized-vertically", () => this._syncManagerBackdrop(record));
    connect(metaWindow, "notify::fullscreen", () => this._syncManagerBackdrop(record));
    connect(metaWindow, "notify::title", () => {
      if (!this._isManagerWindow(metaWindow))
        this._untrackManagerWindow(metaWindow);
    });
    connect(metaWindow, "unmanaging", () => this._untrackManagerWindow(metaWindow));
    connect(actor, "destroy", () => this._untrackManagerWindow(metaWindow));
    this._managerWindows.set(metaWindow, record);
    this._applyManagerWindow(metaWindow);
  }

  _untrackManagerWindow(metaWindow) {
    const record = this._managerWindows.get(metaWindow);
    if (!record) return;
    this._managerWindows.delete(metaWindow);
    record.alive = false;
    for (const [obj, id] of record.signals) {
      try { obj.disconnect(id); } catch (e) {}
    }
    record.signals = [];
    this._destroyManagerBackdrop(record);
  }

  _destroyManagerBackdrop(record) {
    if (record.backdrop) {
      try { record.backdrop.destroy(); } catch (e) {}
    }
    record.backdrop = null;
    record.clone = null;
    record.effect = null;
  }

  _applyManagerWindow(metaWindow) {
    const record = this._managerWindows.get(metaWindow);
    if (!record || !record.alive) return;
    if (!this._managerBlur || !Shell.BlurEffect) {
      this._destroyManagerBackdrop(record);
      return;
    }
    if (!record.backdrop)
      this._createManagerBackdrop(record);
    this._syncManagerBackdrop(record);
  }

  _createManagerBackdrop(record) {
    if (!record.alive || !Shell.BlurEffect) return;
    const background = Main.layoutManager._backgroundGroup || global.window_group;
    if (!background) return;
    try {
      const backdrop = new Clutter.Actor({
        name: "wpcore-manager-blur",
        reactive: false,
        clip_to_allocation: true
      });
      const clone = new Clutter.Clone({source: background, reactive: false});
      backdrop.add_child(clone);
      let effect = null;
      try {
        effect = new Shell.BlurEffect({
          name: "wpcore-manager-blur-effect",
          radius: this._managerBlurRadius,
          brightness: 1.0
        });
      } catch (e) {
        effect = null;
      }
      if (effect) {
        try {
          backdrop.add_effect_with_name("wpcore-manager-blur-effect", effect);
        } catch (e) {
          try { backdrop.add_effect(effect); } catch (e2) { effect = null; }
        }
      }
      if (!effect) {
        try { backdrop.destroy(); } catch (e) {}
        return;
      }
      record.actor.insert_child_at_index(backdrop, 0);
      record.backdrop = backdrop;
      record.clone = clone;
      record.effect = effect;
      this._syncManagerBackdrop(record);
    } catch (e) {
      this._destroyManagerBackdrop(record);
    }
  }

  _syncManagerBackdrop(record) {
    if (!record || !record.alive || !record.backdrop || !record.clone) return;
    try {
      const metaWindow = record.metaWindow;
      if (!this._isManagerWindow(metaWindow)) {
        this._untrackManagerWindow(metaWindow);
        return;
      }
      if (record.effect) {
        try { record.effect.radius = this._managerBlurRadius; } catch (e) {}
      }
      const frame = metaWindow.get_frame_rect();
      let buffer = frame;
      try { buffer = metaWindow.get_buffer_rect(); } catch (e) {}
      const dx = frame.x - buffer.x;
      const dy = frame.y - buffer.y;
      const width = Math.max(1, frame.width);
      const height = Math.max(1, frame.height);
      const backdrop = record.backdrop;
      backdrop.set_position(dx, dy);
      backdrop.set_size(width, height);
      // O clone do grupo de fundo usa coordenadas de palco: desloca o
      // wallpaper para que o trecho visível corresponda à posição da janela.
      record.clone.set_position(-frame.x, -frame.y);
      if (typeof backdrop.set_clip === "function")
        backdrop.set_clip(0, 0, width, height);
    } catch (e) {}
  }

  _refreshManagerBlur(scanWindows) {
    for (const metaWindow of [...this._managerWindows.keys()]) {
      const record = this._managerWindows.get(metaWindow);
      if (!record) continue;
      if (!this._managerBlur) {
        this._destroyManagerBackdrop(record);
      } else if (!record.backdrop) {
        this._createManagerBackdrop(record);
      } else {
        if (record.effect) {
          try { record.effect.radius = this._managerBlurRadius; } catch (e) {}
        }
        this._syncManagerBackdrop(record);
      }
    }
    if (scanWindows && this._managerBlur) {
      try {
        for (const actor of global.get_window_actors()) {
          const metaWindow = actor.get_meta_window();
          if (metaWindow && this._isManagerWindow(metaWindow))
            this._onManagerWindowMapped(metaWindow, actor);
        }
      } catch (e) {}
    }
  }

  _destroyManagerBlur() {
    for (const metaWindow of [...this._managerWindows.keys()])
      this._untrackManagerWindow(metaWindow);
    if (this._managerMapId) {
      try { global.window_manager.disconnect(this._managerMapId); } catch (e) {}
      this._managerMapId = null;
    }
    if (this._managerConfigTimerId) {
      GLib.source_remove(this._managerConfigTimerId);
      this._managerConfigTimerId = 0;
    }
    if (this._managerMonitor) {
      if (this._managerMonitorId) {
        try { this._managerMonitor.disconnect(this._managerMonitorId); } catch (e) {}
        this._managerMonitorId = 0;
      }
      try { this._managerMonitor.cancel(); } catch (e) {}
      this._managerMonitor = null;
    }
  }

  disable() {
    this.StopVideo();
    this._destroyManagerBlur();
    if (this._impl) {
      this._impl.unexport();
      this._impl = null;
    }
    if (this._dbusId) {
      Gio.bus_unown_name(this._dbusId);
      this._dbusId = null;
    }
  }

  // ---------- player ----------

  _startVideo(path) {
    const mpv = GLib.find_program_in_path("mpv");
    if (!mpv) {
      log("wpcore: mpv nao encontrado no PATH");
      return;
    }

    this._videoPath = path;
    this._lastError = null;
    this._socketPath = GLib.build_filenamev([
      GLib.get_user_runtime_dir(),
      `wpcore-mpv-${GLib.uuid_string_random()}.sock`
    ]);

    const args = [
      mpv,
      "--no-config",
      "--vo=gpu-next,gpu,",
      `--hwdec=${this._hwdec}`,
      "--keepaspect=no",
      "--border=no",
      "--no-osc",
      "--no-osd-bar",
      "--no-input-default-bindings",
      "--no-terminal",
      "--msg-level=all=no",
      "--pause=no",
      `--speed=${this._speed}`,
      "--keep-open=yes",
      "--loop-file=inf",
      `--input-ipc-server=${this._socketPath}`,
      "--geometry=50%",
      "--title=WpcoreVideo",
      "--",
      path
    ];

    try {
      this._mpv = Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
      this._mpvPid = Number(this._mpv.get_identifier());
    } catch (e) {
      log("wpcore: falha ao iniciar o mpv: " + e.message);
      this.StopVideo();
      return;
    }

    this._mpv.wait_async(null, (proc, res) => {
      try { proc.wait_finish(res); } catch (e) {}
      if (this._mpv === proc) {
        // Encerramento inesperado: limpa sem deixar a janela órfã.
        this.StopVideo();
      }
    });

    this._mapId = global.window_manager.connectObject("map", (_wm, actor) => {
      const metaWindow = actor.get_meta_window();
      if (metaWindow && metaWindow.get_pid() === this._mpvPid)
        this._attachWindow(metaWindow, actor);
    }, this);

    // A janela pode ter sido mapeada antes de conectarmos ao sinal.
    this._findWindow();
    this._connectIpcWhenReady(0);
  }

  _switchVideo(path) {
    this._videoPath = path;
    this._lastError = null;
    this._sourceW = 0;
    this._sourceH = 0;
    if (this._revealTimerId) {
      GLib.source_remove(this._revealTimerId);
      this._revealTimerId = null;
    }
    this._blackout(true);
    this._sendIpc("loadfile", path, "replace");
    this._sendIpc("set_property", "pause", "no");
    this._sendIpc("set_property", "speed", String(this._speed));
  }

  _connectIpcWhenReady(attempt) {
    if (!this._mpv || !this._socketPath) return;
    if (GLib.file_test(this._socketPath, GLib.FileTest.EXISTS)) {
      try {
        const address = new Gio.UnixSocketAddress({path: this._socketPath});
        this._ipcConnection = new Gio.SocketClient().connect(address, null);
        this._ipcIn = new Gio.DataInputStream({
          base_stream: this._ipcConnection.get_input_stream()
        });
        this._ipcOut = this._ipcConnection.get_output_stream();
        this._sendIpc("observe_property", 1, "video-params");
        this._sendIpc("set_property", "speed", String(this._speed));
        this._readIpc();
        this._ipcTimeoutId = GLib.timeout_add(
          GLib.PRIORITY_DEFAULT,
          IPC_TIMEOUT_MS,
          () => {
            if (this._sourceW === 0)
              log("wpcore: mpv nao informou as dimensoes do video a tempo");
            this._ipcTimeoutId = null;
            return GLib.SOURCE_REMOVE;
          }
        );
      } catch (e) {
        log("wpcore: falha ao conectar no IPC do mpv: " + e.message);
        this.StopVideo();
      }
      return;
    }
    if (attempt >= 100) {
      log("wpcore: IPC do mpv nao apareceu");
      this.StopVideo();
      return;
    }
    this._ipcTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      this._ipcTimerId = null;
      this._connectIpcWhenReady(attempt + 1);
      return GLib.SOURCE_REMOVE;
    });
  }

  _readIpc() {
    if (!this._ipcIn) return;
    this._ipcIn.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
      let bytes;
      try {
        [bytes] = stream.read_line_finish(res);
      } catch (e) {
        return;
      }
      if (!bytes) return;
      try {
        this._handleIpcLine(new TextDecoder().decode(bytes));
      } catch (e) {
        // Linha de IPC ignorada.
      }
      this._readIpc();
    });
  }

  _sendIpc(...command) {
    if (!this._ipcOut) return;
    const payload = JSON.stringify({
      command,
      request_id: ++this._requestId
    }) + "\n";
    try {
      this._ipcOut.write_bytes(new GLib.Bytes(payload), null);
    } catch (e) {
      log("wpcore: falha ao enviar comando ao mpv: " + e.message);
    }
  }

  _handleIpcLine(line) {
    const msg = JSON.parse(line);

    if (msg.event === "file-loaded")
      this._waitingFirstFrame = true;

    if (msg.event === "playback-restart" && this._waitingFirstFrame) {
      this._waitingFirstFrame = false;
      this._onFrameReady();
    }

    if (msg.event === "end-file" && msg.reason === "error") {
      this._waitingFirstFrame = false;
      this._lastError = "Arquivo de vídeo incompatível ou não convertido";
      log("wpcore: mpv nao conseguiu reproduzir o video: " + (this._videoPath || "?"));
      this._blackout(false);
      // Fecha o player com segurança em vez de manter uma janela preta.
      if (this._mpv) this.StopVideo();
      return;
    }

    const params = msg.event === "property-change" && msg.name === "video-params"
      ? msg.data
      : (msg.error === "success" && msg.data && msg.data.w && msg.data.pixelformat
          ? msg.data
          : null);
    if (params && params.w > 0 && params.h > 0) {
      this._sourceW = params.w;
      this._sourceH = params.h;
      this._renderIfReady();
    }
  }

  _onFrameReady() {
    if (this._ipcTimeoutId) {
      GLib.source_remove(this._ipcTimeoutId);
      this._ipcTimeoutId = null;
    }
    this._renderIfReady();
    // Pequeno atraso evita mostrar um quadro ainda em decodificação.
    this._revealTimerId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      BLACKOUT_REVEAL_MS,
      () => {
        this._revealTimerId = null;
        this._blackout(false);
        return GLib.SOURCE_REMOVE;
      }
    );
  }

  // ---------- janela e atores ----------

  _findWindow() {
    if (this._windowActor || !this._mpvPid) return;
    const actor = global.get_window_actors().find(
      (entry) => entry.get_meta_window()?.get_pid() === this._mpvPid
    );
    if (actor)
      this._attachWindow(actor.get_meta_window(), actor);
  }

  _attachWindow(metaWindow, actor) {
    if (!metaWindow || !actor || this._windowActor === actor) return;
    if (this._windowActor) this._forgetWindow();
    if (metaWindow.unmanaging) return;

    this._window = metaWindow;
    this._windowActor = actor;
    this._actorAlive = true;

    actor.connectObject("destroy", () => {
      if (this._windowActor === actor) {
        this._actorAlive = false;
        this._windowActor = null;
        this._window = null;
        this._destroyRenderers();
      }
    }, this);

    try { metaWindow.unmaximize(); } catch (e) {}

    // O player é uma janela de fundo: some das listas do Shell (dock,
    // Activities, alt-tab) sem deixar de ser desenhada no stage.
    if (typeof metaWindow.hide_from_window_list === "function")
      metaWindow.hide_from_window_list();
    else if (typeof metaWindow.set_skip_taskbar === "function")
      metaWindow.set_skip_taskbar(true);
    if (typeof metaWindow.set_skip_pager === "function")
      metaWindow.set_skip_pager(true);

    try {
      const parent = actor.get_parent();
      if (parent) parent.remove_child(actor);
      global.stage.add_child(actor);
      global.stage.set_child_below_sibling(actor, null);
      actor.opacity = 0;
    } catch (e) {
      log("wpcore: nao foi possivel preparar a janela do video: " + e.message);
      this._forgetWindow();
      return;
    }

    metaWindow.connectObject("size-changed", () => this._queueWindowResize(), this);
    this._resizeWindow();
    this._renderIfReady();
  }

  _forgetWindow() {
    if (this._mapId) {
      try { global.window_manager.disconnectObject(this); } catch (e) {}
      this._mapId = null;
    }
    if (this._windowActor) {
      try { this._windowActor.disconnectObject(this); } catch (e) {}
    }
    if (this._window) {
      try { this._window.disconnectObject(this); } catch (e) {}
    }
    this._windowActor = null;
    this._window = null;
    this._actorAlive = false;
  }

  _queueWindowResize() {
    if (this._resizeTimerId) return;
    this._resizeTimerId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._resizeTimerId = null;
      this._resizeWindow();
      return GLib.SOURCE_REMOVE;
    });
  }

  _resizeWindow() {
    if (!this._actorAlive || !this._window || !this._windowActor) return;
    try {
      if (this._window.unmanaging || !this._sourceW) return;
    } catch (e) {
      return;
    }
    const monitors = Main.layoutManager.monitors;
    [this._renderW, this._renderH] = getRenderSize(
      this._scaleMode,
      this._sourceW,
      this._sourceH,
      monitors
    );
    try {
      this._window.move_resize_frame(true, 0, 0, this._renderW, this._renderH);
    } catch (e) {
      return;
    }
    this._reapplyScaling();
  }

  _renderIfReady() {
    if (!this._actorAlive || !this._windowActor || !this._sourceW || !this._sourceH) return;
    if (!this._renderW || !this._renderH)
      this._resizeWindow();
    if (this._wrappers.length === 0)
      this._buildRenderers();
    else
      this._reapplyScaling();
  }

  _buildRenderers() {
    const group = Main.layoutManager._backgroundGroup || global.window_group;
    if (!group || !this._windowActor || !this._actorAlive) return;

    for (const monitor of Main.layoutManager.monitors) {
      if (this._monitorIndices.length > 0 && !this._monitorIndices.includes(monitor.index))
        continue;
      const wrapper = new Clutter.Actor();
      const clone = new Clutter.Clone({source: this._windowActor});
      // Clutter.Color foi substituído por Cogl.Color no GNOME 47+.
      const [, black] = (Clutter.Color ?? Cogl.Color).from_string("#000000");
      const blackout = new Clutter.Actor({
        x: monitor.x,
        y: monitor.y,
        width: monitor.width,
        height: monitor.height,
        background_color: black,
        opacity: 255
      });

      group.add_child(wrapper);
      group.set_child_above_sibling(wrapper, null);
      wrapper.add_child(clone);

      group.add_child(blackout);
      group.set_child_above_sibling(blackout, null);

      const wrapperItem = {wrapper, clone, monitor, alive: true};
      wrapper.connect("destroy", () => { wrapperItem.alive = false; });
      const blackoutItem = {actor: blackout, alive: true};
      blackout.connect("destroy", () => { blackoutItem.alive = false; });
      this._wrappers.push(wrapperItem);
      this._blackouts.push(blackoutItem);
    }
    this._reapplyScaling();
  }

  _reapplyScaling() {
    for (const item of this._wrappers) {
      if (!item.alive) continue;
      try {
        item.clone.set_size(this._renderW || this._sourceW, this._renderH || this._sourceH);
        applyScaling(
          item.wrapper,
          this._scaleMode,
          this._renderW || this._sourceW,
          this._renderH || this._sourceH,
          item.monitor
        );
      } catch (e) {}
    }
  }

  _blackout(enabled) {
    for (const item of this._blackouts) {
      if (!item.alive) continue;
      try { item.actor.opacity = enabled ? 255 : 0; } catch (e) {}
    }
  }

  _destroyRenderers() {
    for (const item of this._wrappers) {
      if (!item.alive) continue;
      item.alive = false;
      try { item.wrapper.destroy(); } catch (e) {}
    }
    for (const item of this._blackouts) {
      if (!item.alive) continue;
      item.alive = false;
      try { item.actor.destroy(); } catch (e) {}
    }
    this._wrappers = [];
    this._blackouts = [];
  }

  _clearTimers() {
    for (const name of [
      "_ipcTimerId",
      "_ipcTimeoutId",
      "_revealTimerId"
    ]) {
      if (this[name]) {
        GLib.source_remove(this[name]);
        this[name] = null;
      }
    }
    if (this._resizeTimerId) {
      GLib.source_remove(this._resizeTimerId);
      this._resizeTimerId = null;
    }
  }
}
