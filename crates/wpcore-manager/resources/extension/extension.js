import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Clutter from "gi://Clutter";
import Cogl from "gi://Cogl";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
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
        }),
        -1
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
      path: this._videoPath,
      playing: Boolean(this._mpv),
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

    this._restoreWindowActor();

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

  disable() {
    this.StopVideo();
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
      this._blackout(false);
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
    if (!metaWindow || this._windowActor === actor) return;
    this._window = metaWindow;
    this._windowActor = actor;

    actor.connectObject("destroy", () => {
      this._windowActor = null;
      this._window = null;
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

    const parent = actor.get_parent();
    if (parent) parent.remove_child(actor);
    global.stage.add_child(actor);
    global.stage.set_child_below_sibling(actor, null);
    actor.opacity = 0;

    metaWindow.connectObject("size-changed", () => this._queueWindowResize(), this);
    this._resizeWindow();
    this._renderIfReady();
  }

  _restoreWindowActor() {
    if (this._mapId) {
      global.window_manager.disconnectObject(this);
      this._mapId = null;
    }
    if (!this._windowActor) return;
    const actor = this._windowActor;
    const metaWindow = this._window;
    this._windowActor = null;
    actor.opacity = 255;
    try { actor.disconnectObject(this); } catch (e) {}
    if (metaWindow) {
      if (typeof metaWindow.show_in_window_list === "function")
        metaWindow.show_in_window_list();
      else if (typeof metaWindow.set_skip_taskbar === "function")
        metaWindow.set_skip_taskbar(false);
      if (typeof metaWindow.set_skip_pager === "function")
        metaWindow.set_skip_pager(false);
    }
    const parent = actor.get_parent();
    if (parent) parent.remove_child(actor);
    global.window_group.add_child(actor);
    this._window = null;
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
    if (!this._window || this._window.unmanaging || !this._sourceW) return;
    const monitors = Main.layoutManager.monitors;
    [this._renderW, this._renderH] = getRenderSize(
      this._scaleMode,
      this._sourceW,
      this._sourceH,
      monitors
    );
    this._window.move_resize_frame(true, 0, 0, this._renderW, this._renderH);
    this._reapplyScaling();
  }

  _renderIfReady() {
    if (!this._windowActor || !this._sourceW || !this._sourceH) return;
    if (!this._renderW || !this._renderH)
      this._resizeWindow();
    if (this._wrappers.length === 0)
      this._buildRenderers();
    else
      this._reapplyScaling();
  }

  _buildRenderers() {
    const group = Main.layoutManager._backgroundGroup || global.window_group;
    if (!group || !this._windowActor) return;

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

      this._wrappers.push({wrapper, clone, monitor});
      this._blackouts.push(blackout);
    }
    this._reapplyScaling();
  }

  _reapplyScaling() {
    for (const {wrapper, clone, monitor} of this._wrappers) {
      clone.set_size(this._renderW || this._sourceW, this._renderH || this._sourceH);
      applyScaling(
        wrapper,
        this._scaleMode,
        this._renderW || this._sourceW,
        this._renderH || this._sourceH,
        monitor
      );
    }
  }

  _blackout(enabled) {
    for (const actor of this._blackouts)
      actor.opacity = enabled ? 255 : 0;
  }

  _destroyRenderers() {
    for (const {wrapper} of this._wrappers) {
      try { wrapper.destroy(); } catch (e) {}
    }
    for (const actor of this._blackouts) {
      try { actor.destroy(); } catch (e) {}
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
