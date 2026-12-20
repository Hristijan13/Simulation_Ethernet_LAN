(function () {
  "use strict";

  const PROTO_INFO = {
    csmacd:
      "IEEE 802.3 CSMA/CD: Listens before transmitting (1-persistent). Monitors wire while transmitting; on collision, aborts immediately, sends a Jam signal, and runs Binary Exponential Backoff (r ∈ [0, 2^k - 1]).",
    pure_aloha:
      "Pure ALOHA: Each station transmits immediately whenever data is ready without sensing the channel. Vulnerable period is 2T; theoretical peak S = 1/(2e) ≈ 18.4% at G = 0.5.",
    slotted_aloha:
      "Slotted ALOHA: Time is divided into discrete slots of duration T. Stations only start transmitting at slot boundaries. Vulnerable period is T; peak S = 1/e ≈ 36.8% at G = 1.0.",
    "1p_csma":
      "1-Persistent CSMA: If the channel is idle, transmits immediately. If busy, keeps listening continuously and transmits the instant it clears (no early abort on collision).",
    np_csma:
      "Non-Persistent CSMA: If the channel is busy, does not monitor continuously; backs off for a random interval before sensing again (fewer collisions at high G).",
    pp_csma:
      "p-Persistent CSMA: In slotted time, when the channel is idle, transmits with probability p and defers to the next slot with probability (1 - p).",
    switched:
      "Switched Full-Duplex Ethernet: Each host connects to a dedicated L2 Switch port with isolated TX/RX paths. CSMA/CD is disabled and collisions drop to 0!"
  };

  const elProto = document.getElementById("protocolSelect");
  const elProtoDesc = document.getElementById("protocolDesc");
  const elN = document.getElementById("stationsRange");
  const elNVal = document.getElementById("stationsVal");
  const elG = document.getElementById("loadRange");
  const elGVal = document.getElementById("loadVal");
  const elFrame = document.getElementById("frameRange");
  const elFrameVal = document.getElementById("frameVal");
  const elCable = document.getElementById("cableRange");
  const elCableVal = document.getElementById("cableVal");
  const elPGroup = document.getElementById("pGroup");
  const elP = document.getElementById("pRange");
  const elPVal = document.getElementById("pVal");
  const elSpeed = document.getElementById("speedRange");
  const elSpeedVal = document.getElementById("speedVal");

  const btnPlay = document.getElementById("btnPlay");
  const btnReset = document.getElementById("btnReset");
  const btnSendOne = document.getElementById("btnSendOne");
  const btnForceCollision = document.getElementById("btnForceCollision");
  const btnRunSweep = document.getElementById("btnRunSweep");
  const btnTheme = document.getElementById("btnTheme");
  const btnClearLog = document.getElementById("btnClearLog");

  const rttRuleBox = document.getElementById("rttRuleBox");
  const rttDetails = document.getElementById("rttDetails");

  const kpiThroughput = document.getElementById("kpiThroughput");
  const kpiTheo = document.getElementById("kpiTheo");
  const kpiSuccess = document.getElementById("kpiSuccess");
  const kpiUtil = document.getElementById("kpiUtil");
  const kpiCollisions = document.getElementById("kpiCollisions");
  const kpiCollRate = document.getElementById("kpiCollRate");
  const kpiDelay = document.getElementById("kpiDelay");
  const kpiTime = document.getElementById("kpiTime");
  const eventLog = document.getElementById("eventLog");

  const topoCanvas = document.getElementById("topologyCanvas");
  const topoCtx = topoCanvas.getContext("2d");
  const timeCanvas = document.getElementById("timelineCanvas");
  const timeCtx = timeCanvas.getContext("2d");
  const chartCanvas = document.getElementById("chartCanvas");
  const chartCtx = chartCanvas.getContext("2d");

  const state = {
    protocol: "csmacd",
    N: 6,
    G: 1.2,
    frameBytes: 256,
    cableMeters: 1000,
    pProb: 0.3,
    speed: 1.0,
    running: true,
    simT: 0,
    stations: [],
    activeTx: [],
    timelineHistory: [],
    successFrames: 0,
    collisionEvents: 0,
    totalAttempts: 0,
    successTimeAcc: 0,
    delaySumMs: 0,
    sweepData: null
  };

  function getPhysics() {
    const bitRate = 10e6;
    const vProp = 2e8;
    const tFrameSec = (state.frameBytes * 8) / bitRate;
    const tpSec = state.cableMeters / vProp;
    const a = tpSec / tFrameSec;
    const slotT = Math.max(0.04, 2 * a);
    return { tFrameSec, tpSec, a, slotT };
  }

  function expSample(rate) {
    const u = Math.max(1e-9, Math.random());
    return -Math.log(u) / rate;
  }

  function addLog(msg, cls = "log-info") {
    const phys = getPhysics();
    const ms = (state.simT * phys.tFrameSec * 1000).toFixed(2);
    const div = document.createElement("div");
    div.className = "log-item " + cls;
    div.textContent = `[t=${ms} ms] ${msg}`;
    eventLog.prepend(div);
    while (eventLog.children.length > 90) {
      eventLog.removeChild(eventLog.lastChild);
    }
  }

  function initStations() {
    state.stations = [];
    const perStationRate = Math.max(0.01, state.G / state.N);
    for (let i = 0; i < state.N; i++) {
      state.stations.push({
        id: i,
        xNorm: (i + 0.5) / state.N,
        status: "idle",
        nextArrival: state.simT + expSample(perStationRate),
        queuedAt: null,
        retries: 0,
        backoffUntil: 0,
        txStart: 0,
        txEnd: 0,
        jamUntil: 0,
        collided: false
      });
    }
  }

  function resetSimulation() {
    state.simT = 0;
    state.activeTx = [];
    state.timelineHistory = [];
    state.successFrames = 0;
    state.collisionEvents = 0;
    state.totalAttempts = 0;
    state.successTimeAcc = 0;
    state.delaySumMs = 0;
    initStations();
    eventLog.innerHTML = "";
    addLog(`Simulation reset (${state.protocol.toUpperCase()}, N=${state.N}, G=${state.G.toFixed(1)}, L=${state.frameBytes}B).`);
    updateRTTBox();
    updateKPIs();
  }

  function updateRTTBox() {
    const phys = getPhysics();
    const tFrameUs = (phys.tFrameSec * 1e6).toFixed(1);
    const rttUs = (2 * phys.tpSec * 1e6).toFixed(1);
    const minBytes = Math.ceil((2 * phys.tpSec * 10e6) / 8);

    if (state.protocol === "switched") {
      rttRuleBox.className = "rtt-box ok";
      rttDetails.innerHTML =
        `Full-Duplex Switch: Each link has isolated TX/RX paths.<br>` +
        `T_frame = ${tFrameUs} µs | RTT = ${rttUs} µs | CSMA/CD is <b>disabled (0 collisions)</b>.`;
      return;
    }

    const ok = phys.tFrameSec >= 2 * phys.tpSec;
    rttRuleBox.className = ok ? "rtt-box ok" : "rtt-box warn";
    rttDetails.innerHTML =
      `T_frame = <b>${tFrameUs} µs</b> | RTT (2·t_p) = <b>${rttUs} µs</b> | a = ${phys.a.toFixed(3)}<br>` +
      (ok
        ? `✔ Satisfied: Frame duration exceeds RTT (min for this cable: ${minBytes} B).`
        : `⚠ Violated! Frame is too short for this cable (requires ≥ ${minBytes} B) — undetected collisions possible!`);
  }

  function isChannelBusyAt(station, t, phys) {
    if (state.protocol === "switched") return false;
    for (const tx of state.activeTx) {
      if (tx.stationId === station.id) continue;
      const dist = Math.abs(station.xNorm - tx.xNorm);
      const prop = dist * phys.a;
      if (t >= tx.start + prop && t <= tx.end + prop) {
        return true;
      }
    }
    return false;
  }

  function startTransmission(st, t, phys) {
    st.status = "tx";
    st.txStart = t;
    st.txEnd = t + 1.0;
    st.collided = false;
    if (st.queuedAt === null) st.queuedAt = t;
    state.totalAttempts += 1;

    const txObj = {
      stationId: st.id,
      xNorm: st.xNorm,
      start: t,
      end: t + 1.0,
      collided: false,
      aborted: false,
      completed: false,
      jamEnd: -1
    };
    state.activeTx.push(txObj);
  }

  function scheduleBackoff(st, t, phys, isCollision) {
    if (isCollision) {
      st.retries += 1;
      if (st.retries > 16) {
        addLog(`PC ${st.id + 1}: Frame dropped after 16 consecutive collisions!`, "log-err");
        st.retries = 0;
        st.queuedAt = null;
        st.status = "idle";
        st.nextArrival = t + expSample(Math.max(0.01, state.G / state.N));
        return;
      }
      if (state.protocol === "csmacd") {
        const k = Math.min(10, st.retries);
        const r = Math.floor(Math.random() * (1 << k));
        const waitT = r * Math.max(0.06, 2 * phys.a);
        st.backoffUntil = t + waitT;
        st.status = "backoff";
        state.timelineHistory.push({
          stationId: st.id,
          start: t,
          end: st.backoffUntil,
          type: "backoff"
        });
        addLog(`PC ${st.id + 1}: BEB k=${k}, r=${r} → waiting ${(waitT * phys.tFrameSec * 1000).toFixed(2)} ms`, "log-warn");
        return;
      }
    }
    const waitT = 0.25 + Math.random() * 1.6;
    st.backoffUntil = t + waitT;
    st.status = "backoff";
    state.timelineHistory.push({
      stationId: st.id,
      start: t,
      end: st.backoffUntil,
      type: "backoff"
    });
  }

  function stepSimulation(dt) {
    const phys = getPhysics();
    const prevT = state.simT;
    const t = prevT + dt;
    state.simT = t;

    const perRate = Math.max(0.01, state.G / state.N);
    const slotLen = state.protocol === "slotted_aloha" ? 1.0 : Math.max(0.08, phys.a);
    const crossedSlot = Math.floor(prevT / slotLen) !== Math.floor(t / slotLen);

    for (const st of state.stations) {
      if (st.status === "idle" && t >= st.nextArrival) {
        st.queuedAt = t;
        attemptStart(st, t, phys, true);
      } else if (st.status === "backoff" && t >= st.backoffUntil) {
        attemptStart(st, t, phys, false);
      } else if (st.status === "waiting") {
        if (state.protocol === "1p_csma" || state.protocol === "csmacd") {
          if (!isChannelBusyAt(st, t, phys)) {
            startTransmission(st, t, phys);
          }
        } else if (state.protocol === "pp_csma" && crossedSlot) {
          if (!isChannelBusyAt(st, t, phys)) {
            if (Math.random() <= state.pProb) {
              startTransmission(st, t, phys);
            }
          }
        }
      } else if (st.status === "slotted_wait" && crossedSlot) {
        startTransmission(st, t, phys);
      }
    }

    if (state.protocol !== "switched") {
      for (let i = 0; i < state.activeTx.length; i++) {
        for (let j = i + 1; j < state.activeTx.length; j++) {
          const aTx = state.activeTx[i];
          const bTx = state.activeTx[j];
          if (aTx.completed || bTx.completed) continue;
          if (aTx.aborted && bTx.aborted) continue;
          const dist = Math.abs(aTx.xNorm - bTx.xNorm);
          const prop = dist * phys.a;
          const overlapAB = Math.min(bTx.end, aTx.end + prop) > Math.max(bTx.start, aTx.start + prop);
          const overlapBA = Math.min(aTx.end, bTx.end + prop) > Math.max(aTx.start, bTx.start + prop);
          if (overlapAB || overlapBA) {
            if (!aTx.collided || !bTx.collided) {
              state.collisionEvents += 1;
              addLog(`COLLISION between PC ${aTx.stationId + 1} and PC ${bTx.stationId + 1}!`, "log-err");
            }
            aTx.collided = true;
            bTx.collided = true;

            if (state.protocol === "csmacd") {
              const jamDur = 0.08;
              if (!aTx.aborted) {
                aTx.aborted = true;
                aTx.end = Math.min(aTx.end, t + jamDur);
                const stA = state.stations[aTx.stationId];
                stA.status = "jam";
                stA.txEnd = aTx.end;
                stA.collided = true;
              }
              if (!bTx.aborted) {
                bTx.aborted = true;
                bTx.end = Math.min(bTx.end, t + jamDur);
                const stB = state.stations[bTx.stationId];
                stB.status = "jam";
                stB.txEnd = bTx.end;
                stB.collided = true;
              }
            } else {
              state.stations[aTx.stationId].collided = true;
              state.stations[bTx.stationId].collided = true;
            }
          }
        }
      }
    }

    for (const tx of state.activeTx) {
      if (!tx.completed && t >= tx.end) {
        tx.completed = true;
        const st = state.stations[tx.stationId];
        if (st.status === "tx" || st.status === "jam") {
          state.timelineHistory.push({
            stationId: st.id,
            start: tx.start,
            end: tx.end,
            type: tx.collided ? "collision" : "success"
          });
          if (!tx.collided) {
            state.successFrames += 1;
            state.successTimeAcc += 1.0;
            const delayMs = (t - (st.queuedAt ?? tx.start)) * phys.tFrameSec * 1000;
            state.delaySumMs += delayMs;
            st.retries = 0;
            st.queuedAt = null;
            st.status = "idle";
            st.nextArrival = t + expSample(perRate);
            addLog(`PC ${st.id + 1}: Frame transmitted successfully (${state.frameBytes}B).`, "log-ok");
          } else {
            scheduleBackoff(st, t, phys, true);
          }
        }
      }
    }

    state.activeTx = state.activeTx.filter((tx) => t < tx.end + phys.a + 0.15);
    const minHist = Math.max(0, t - 14);
    if (state.timelineHistory.length > 260) {
      state.timelineHistory = state.timelineHistory.filter((seg) => seg.end >= minHist);
    }
  }

  function attemptStart(st, t, phys, isNew) {
    if (state.protocol === "pure_aloha") {
      startTransmission(st, t, phys);
    } else if (state.protocol === "slotted_aloha") {
      st.status = "slotted_wait";
    } else if (state.protocol === "switched") {
      startTransmission(st, t, phys);
    } else if (state.protocol === "1p_csma" || state.protocol === "csmacd") {
      if (isChannelBusyAt(st, t, phys)) {
        st.status = "waiting";
      } else {
        startTransmission(st, t, phys);
      }
    } else if (state.protocol === "np_csma") {
      if (isChannelBusyAt(st, t, phys)) {
        scheduleBackoff(st, t, phys, false);
      } else {
        startTransmission(st, t, phys);
      }
    } else if (state.protocol === "pp_csma") {
      if (isChannelBusyAt(st, t, phys)) {
        st.status = "waiting";
      } else if (Math.random() <= state.pProb) {
        startTransmission(st, t, phys);
      } else {
        st.status = "waiting";
      }
    }
  }

  function drawTopology() {
    const w = topoCanvas.width;
    const h = topoCanvas.height;
    const dark = document.body.classList.contains("dark");
    topoCtx.clearRect(0, 0, w, h);

    const phys = getPhysics();
    const padX = 55;
    const busW = w - padX * 2;
    const busY = state.protocol === "switched" ? 58 : 74;

    if (state.protocol === "switched") {
      const swW = 240;
      const swH = 44;
      const swX = w / 2 - swW / 2;
      const swY = 18;
      topoCtx.fillStyle = "#1d4ed8";
      topoCtx.strokeStyle = "#1e3a8a";
      topoCtx.lineWidth = 2;
      roundRect(topoCtx, swX, swY, swW, swH, 8, true, true);
      topoCtx.fillStyle = "#ffffff";
      topoCtx.font = "bold 13px Segoe UI";
      topoCtx.textAlign = "center";
      topoCtx.fillText("L2 Ethernet SWITCH (Full-Duplex)", w / 2, swY + 26);

      for (const st of state.stations) {
        const sx = padX + st.xNorm * busW;
        const sy = 158;
        topoCtx.strokeStyle = st.status === "tx" ? "#10b981" : "#64748b";
        topoCtx.lineWidth = st.status === "tx" ? 3 : 1.6;
        topoCtx.beginPath();
        topoCtx.moveTo(sx, sy);
        topoCtx.lineTo(w / 2, swY + swH);
        topoCtx.stroke();

        if (st.status === "tx") {
          const prog = Math.min(1, (state.simT - st.txStart) / 1.0);
          const px = sx + (w / 2 - sx) * prog;
          const py = sy + (swY + swH - sy) * prog;
          topoCtx.fillStyle = "#10b981";
          topoCtx.beginPath();
          topoCtx.arc(px, py, 6, 0, Math.PI * 2);
          topoCtx.fill();
        }
      }
    } else {
      topoCtx.strokeStyle = dark ? "#475569" : "#334155";
      topoCtx.lineWidth = 6;
      topoCtx.beginPath();
      topoCtx.moveTo(padX, busY);
      topoCtx.lineTo(padX + busW, busY);
      topoCtx.stroke();

      for (const tx of state.activeTx) {
        const originX = padX + tx.xNorm * busW;
        const elapsedStart = Math.max(0, state.simT - tx.start);
        const elapsedEnd = Math.max(0, state.simT - tx.end);
        const prop = Math.max(0.015, phys.a);
        const outerDist = (elapsedStart / prop) * busW;
        const innerDist = (elapsedEnd / prop) * busW;

        const leftOut = Math.max(padX, originX - outerDist);
        const leftIn = Math.max(padX, originX - innerDist);
        const rightOut = Math.min(padX + busW, originX + outerDist);
        const rightIn = Math.min(padX + busW, originX + innerDist);

        topoCtx.fillStyle = tx.collided ? "rgba(239, 68, 68, 0.72)" : "rgba(16, 185, 129, 0.72)";
        if (leftIn > leftOut) {
          topoCtx.fillRect(leftOut, busY - 6, leftIn - leftOut, 12);
        }
        if (rightOut > rightIn) {
          topoCtx.fillRect(rightIn, busY - 6, rightOut - rightIn, 12);
        }
      }
    }

    for (const st of state.stations) {
      const sx = padX + st.xNorm * busW;
      const sy = 158;

      if (state.protocol !== "switched") {
        topoCtx.strokeStyle = dark ? "#64748b" : "#94a3b8";
        topoCtx.lineWidth = 2;
        topoCtx.beginPath();
        topoCtx.moveTo(sx, busY);
        topoCtx.lineTo(sx, sy);
        topoCtx.stroke();
      }

      let fill = dark ? "#1e293b" : "#e2e8f0";
      let stroke = "#64748b";
      let stText = "Idle";
      if (st.status === "tx") {
        fill = "#10b981";
        stroke = "#047857";
        stText = "Sending";
      } else if (st.status === "jam") {
        fill = "#ef4444";
        stroke = "#991b1b";
        stText = "COLLISION";
      } else if (st.status === "backoff") {
        fill = "#f59e0b";
        stroke = "#b45309";
        stText = `Backoff (${st.retries})`;
      } else if (st.status === "waiting" || st.status === "slotted_wait") {
        fill = "#3b82f6";
        stroke = "#1d4ed8";
        stText = "Waiting";
      }

      topoCtx.fillStyle = fill;
      topoCtx.strokeStyle = stroke;
      topoCtx.lineWidth = 2;
      roundRect(topoCtx, sx - 32, sy, 64, 42, 7, true, true);

      topoCtx.fillStyle = st.status === "idle" ? (dark ? "#f1f5f9" : "#0f172a") : "#ffffff";
      topoCtx.font = "bold 12px Segoe UI";
      topoCtx.textAlign = "center";
      topoCtx.fillText(`PC ${st.id + 1}`, sx, sy + 18);
      topoCtx.font = "10px Segoe UI";
      topoCtx.fillText(stText, sx, sy + 33);
    }

    topoCtx.fillStyle = dark ? "#94a3b8" : "#475569";
    topoCtx.font = "11px Segoe UI";
    topoCtx.textAlign = "left";
    const physLbl =
      state.protocol === "switched"
        ? `Topology: Star (Switch) | ${state.N} isolated collision domains`
        : `Segment: ${state.cableMeters} m (t_p = ${(phys.tpSec * 1e6).toFixed(2)} µs, a = ${phys.a.toFixed(3)})`;
    topoCtx.fillText(physLbl, 14, h - 10);
  }

  function drawTimeline() {
    const w = timeCanvas.width;
    const h = timeCanvas.height;
    const dark = document.body.classList.contains("dark");
    timeCtx.clearRect(0, 0, w, h);

    const leftPad = 56;
    const rightPad = 14;
    const topPad = 16;
    const bottomPad = 22;
    const plotW = w - leftPad - rightPad;
    const plotH = h - topPad - bottomPad;
    const windowT = 10.0;
    const tEnd = Math.max(windowT, state.simT);
    const tStart = tEnd - windowT;

    const rowH = plotH / state.N;

    for (let i = 0; i < state.N; i++) {
      const y = topPad + i * rowH;
      timeCtx.strokeStyle = dark ? "rgba(148,163,184,0.16)" : "rgba(148,163,184,0.3)";
      timeCtx.lineWidth = 1;
      timeCtx.beginPath();
      timeCtx.moveTo(leftPad, y + rowH / 2);
      timeCtx.lineTo(leftPad + plotW, y + rowH / 2);
      timeCtx.stroke();

      timeCtx.fillStyle = dark ? "#cbd5e1" : "#334155";
      timeCtx.font = "bold 11px Segoe UI";
      timeCtx.textAlign = "right";
      timeCtx.fillText(`PC ${i + 1}`, leftPad - 8, y + rowH / 2 + 4);
    }

    if (state.protocol === "slotted_aloha") {
      timeCtx.strokeStyle = dark ? "rgba(59,130,246,0.22)" : "rgba(29,78,216,0.16)";
      timeCtx.setLineDash([4, 4]);
      for (let s = Math.ceil(tStart); s <= Math.floor(tEnd); s++) {
        const x = leftPad + ((s - tStart) / windowT) * plotW;
        timeCtx.beginPath();
        timeCtx.moveTo(x, topPad);
        timeCtx.lineTo(x, topPad + plotH);
        timeCtx.stroke();
      }
      timeCtx.setLineDash([]);
    }

    const drawSeg = (stId, sT, eT, type) => {
      if (eT < tStart || sT > tEnd) return;
      const cs = Math.max(tStart, sT);
      const ce = Math.min(tEnd, eT);
      const x1 = leftPad + ((cs - tStart) / windowT) * plotW;
      const x2 = leftPad + ((ce - tStart) / windowT) * plotW;
      const y = topPad + stId * rowH + rowH * 0.2;
      const bh = Math.max(6, rowH * 0.6);

      if (type === "success") timeCtx.fillStyle = "#10b981";
      else if (type === "collision") timeCtx.fillStyle = "#ef4444";
      else if (type === "backoff") timeCtx.fillStyle = "#f59e0b";
      else timeCtx.fillStyle = "#3b82f6";

      timeCtx.fillRect(x1, y, Math.max(2, x2 - x1), bh);
    };

    for (const seg of state.timelineHistory) {
      drawSeg(seg.stationId, seg.start, seg.end, seg.type);
    }
    for (const tx of state.activeTx) {
      drawSeg(tx.stationId, tx.start, Math.min(state.simT, tx.end), tx.collided ? "collision" : "success");
    }

    timeCtx.fillStyle = dark ? "#94a3b8" : "#475569";
    timeCtx.font = "10.5px Segoe UI";
    timeCtx.textAlign = "center";
    timeCtx.fillText(`Time Window: [${tStart.toFixed(1)}T — ${tEnd.toFixed(1)}T]`, leftPad + plotW / 2, h - 6);
  }

  function runFastSweep() {
    const GList = [0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
    const phys = getPhysics();
    const aVal = Math.min(0.15, Math.max(0.01, phys.a));
    const simLen = 900.0;

    function simAloha(G, slotted) {
      if (slotted) {
        let ok = 0;
        for (let s = 0; s < simLen; s++) {
          const L = Math.exp(-G);
          let k = 0, p = 1;
          do { k++; p *= Math.random(); } while (p > L);
          if (k - 1 === 1) ok++;
        }
        return ok / simLen;
      }
      const arr = [];
      let cur = 0;
      while (cur < simLen) { cur += expSample(G); if (cur < simLen) arr.push(cur); }
      let ok = 0;
      for (let i = 0; i < arr.length; i++) {
        const pOk = i === 0 || arr[i] - arr[i - 1] >= 1.0;
        const nOk = i === arr.length - 1 || arr[i + 1] - arr[i] >= 1.0;
        if (pOk && nOk) ok++;
      }
      return ok / simLen;
    }

    function simCSMACD(G) {
      const arr = [];
      let cur = 0;
      while (cur < simLen) { cur += expSample(G); if (cur < simLen) arr.push(cur); }
      let vuln = -1, busy = -1, start = -1, col = false, okT = 0;
      for (const t of arr) {
        if (t >= busy) {
          if (start >= 0 && !col) okT += 1.0;
          start = t; col = false; vuln = t + aVal; busy = t + 1.0 + aVal;
        } else if (t < vuln) {
          col = true;
          busy = Math.min(busy, t + aVal + 0.03);
          vuln = -1;
        }
      }
      if (start >= 0 && !col) okT += 1.0;
      return Math.min(0.99, okT / simLen);
    }

    function simNPCSMA(G) {
      const arr = [];
      let cur = 0;
      while (cur < simLen) { cur += expSample(G); if (cur < simLen) arr.push(cur); }
      let vuln = -1, busy = -1, cnt = 0, okT = 0;
      for (const t of arr) {
        if (t >= busy) {
          if (cnt === 1) okT += 1.0;
          cnt = 1; vuln = t + aVal; busy = t + 1.0 + aVal;
        } else if (t < vuln) {
          cnt++; busy = Math.max(busy, t + 1.0 + aVal);
        }
      }
      if (cnt === 1) okT += 1.0;
      return okT / simLen;
    }

    state.sweepData = GList.map((G) => ({
      G,
      pure: simAloha(G, false),
      slotted: simAloha(G, true),
      np: simNPCSMA(G),
      cd: simCSMACD(G)
    }));
    addLog("Completed S vs G comparison sweep across all protocols!", "log-ok");
    drawChart();
  }

  function drawChart() {
    const w = chartCanvas.width;
    const h = chartCanvas.height;
    const dark = document.body.classList.contains("dark");
    chartCtx.clearRect(0, 0, w, h);

    const padL = 46, padR = 16, padT = 20, padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const maxG = 5.0;

    chartCtx.strokeStyle = dark ? "rgba(148,163,184,0.16)" : "rgba(148,163,184,0.35)";
    chartCtx.lineWidth = 1;
    for (let yv = 0; yv <= 1.0; yv += 0.2) {
      const y = padT + ph * (1 - yv);
      chartCtx.beginPath(); chartCtx.moveTo(padL, y); chartCtx.lineTo(padL + pw, y); chartCtx.stroke();
      chartCtx.fillStyle = dark ? "#94a3b8" : "#475569";
      chartCtx.font = "10px Segoe UI";
      chartCtx.textAlign = "right";
      chartCtx.fillText(yv.toFixed(1), padL - 6, y + 3);
    }
    for (let gv = 0; gv <= 5; gv++) {
      const x = padL + (gv / maxG) * pw;
      chartCtx.beginPath(); chartCtx.moveTo(x, padT); chartCtx.lineTo(x, padT + ph); chartCtx.stroke();
      chartCtx.fillStyle = dark ? "#94a3b8" : "#475569";
      chartCtx.textAlign = "center";
      chartCtx.fillText(String(gv), x, padT + ph + 14);
    }

    const toXY = (G, S) => [padL + (G / maxG) * pw, padT + ph * (1 - Math.min(1, S))];

    const drawTheo = (fn, color, dashed) => {
      chartCtx.strokeStyle = color;
      chartCtx.lineWidth = 1.6;
      if (dashed) chartCtx.setLineDash([5, 4]);
      chartCtx.beginPath();
      for (let i = 0; i <= 100; i++) {
        const g = (i / 100) * maxG;
        const [x, y] = toXY(g, fn(g));
        if (i === 0) chartCtx.moveTo(x, y); else chartCtx.lineTo(x, y);
      }
      chartCtx.stroke();
      chartCtx.setLineDash([]);
    };

    drawTheo((g) => g * Math.exp(-2 * g), "#ef4444", true);
    drawTheo((g) => g * Math.exp(-g), "#f59e0b", true);

    if (state.sweepData) {
      const drawSeries = (key, color) => {
        chartCtx.strokeStyle = color;
        chartCtx.lineWidth = 2.2;
        chartCtx.beginPath();
        state.sweepData.forEach((pt, idx) => {
          const [x, y] = toXY(pt.G, pt[key]);
          if (idx === 0) chartCtx.moveTo(x, y); else chartCtx.lineTo(x, y);
        });
        chartCtx.stroke();
      };
      drawSeries("np", "#0ea5e9");
      drawSeries("cd", "#10b981");
    }

    const liveS = state.simT > 0.2 ? Math.min(1.0, state.successTimeAcc / state.simT) : 0;
    const [lx, ly] = toXY(state.G, liveS);
    chartCtx.fillStyle = dark ? "#ffffff" : "#0f172a";
    chartCtx.beginPath();
    chartCtx.arc(lx, ly, 6, 0, Math.PI * 2);
    chartCtx.fill();
    chartCtx.strokeStyle = "#10b981";
    chartCtx.lineWidth = 2;
    chartCtx.stroke();

    chartCtx.font = "10.5px Segoe UI";
    chartCtx.textAlign = "left";
    const leg = [
      ["-- Pure ALOHA", "#ef4444"],
      ["-- Slotted ALOHA", "#f59e0b"],
      ["— Non-Pers CSMA", "#0ea5e9"],
      ["— CSMA/CD", "#10b981"]
    ];
    let lxPos = padL + 8;
    for (const [txt, col] of leg) {
      chartCtx.fillStyle = col;
      chartCtx.fillText(txt, lxPos, padT + 12);
      lxPos += chartCtx.measureText(txt).width + 12;
    }

    chartCtx.fillStyle = dark ? "#cbd5e1" : "#334155";
    chartCtx.textAlign = "center";
    chartCtx.fillText("Offered Load (G)", padL + pw / 2, h - 5);
  }

  function updateKPIs() {
    const phys = getPhysics();
    const sLive = state.simT > 0.2 ? Math.min(1.0, state.successTimeAcc / state.simT) : 0;
    kpiThroughput.textContent = sLive.toFixed(3);

    let theoStr = "Depends on a";
    if (state.protocol === "pure_aloha") theoStr = `Theory: ${(state.G * Math.exp(-2 * state.G)).toFixed(3)}`;
    else if (state.protocol === "slotted_aloha") theoStr = `Theory: ${(state.G * Math.exp(-state.G)).toFixed(3)}`;
    else if (state.protocol === "csmacd") theoStr = `Peak eff.: ${(100 / (1 + 2 * Math.E * phys.a)).toFixed(1)}%`;
    else if (state.protocol === "switched") theoStr = "Theory: 100% (0 collisions)";
    kpiTheo.textContent = theoStr;

    kpiSuccess.textContent = String(state.successFrames);
    kpiUtil.textContent = `Channel Utilization: ${(sLive * 100).toFixed(1)}%`;
    kpiCollisions.textContent = String(state.collisionEvents);
    const collRate = state.totalAttempts > 0 ? (state.collisionEvents / state.totalAttempts) * 100 : 0;
    kpiCollRate.textContent = `Collisions / Attempts: ${collRate.toFixed(1)}%`;

    const avgDelay = state.successFrames > 0 ? state.delaySumMs / state.successFrames : 0;
    kpiDelay.textContent = `${avgDelay.toFixed(2)} ms`;
    kpiTime.textContent = `Sim Time: ${(state.simT * phys.tFrameSec * 1000).toFixed(1)} ms`;
  }

  function roundRect(ctx, x, y, width, height, radius, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    if (fill) ctx.fill();
    if (stroke) ctx.stroke();
  }

  elProto.addEventListener("change", () => {
    state.protocol = elProto.value;
    elProtoDesc.textContent = PROTO_INFO[state.protocol];
    elPGroup.style.display = state.protocol === "pp_csma" ? "flex" : "none";
    resetSimulation();
  });

  elN.addEventListener("input", () => {
    state.N = parseInt(elN.value, 10);
    elNVal.textContent = String(state.N);
    resetSimulation();
  });

  elG.addEventListener("input", () => {
    state.G = parseFloat(elG.value);
    elGVal.textContent = state.G.toFixed(2);
  });

  elFrame.addEventListener("input", () => {
    state.frameBytes = parseInt(elFrame.value, 10);
    elFrameVal.textContent = `${state.frameBytes} B`;
    updateRTTBox();
  });

  elCable.addEventListener("input", () => {
    state.cableMeters = parseInt(elCable.value, 10);
    elCableVal.textContent = `${state.cableMeters} m`;
    updateRTTBox();
  });

  elP.addEventListener("input", () => {
    state.pProb = parseFloat(elP.value);
    elPVal.textContent = state.pProb.toFixed(2);
  });

  elSpeed.addEventListener("input", () => {
    state.speed = parseFloat(elSpeed.value);
    elSpeedVal.textContent = `${state.speed.toFixed(2)}x`;
  });

  btnPlay.addEventListener("click", () => {
    state.running = !state.running;
    btnPlay.textContent = state.running ? "⏸ Pause" : "▶ Resume";
  });

  btnReset.addEventListener("click", resetSimulation);
  btnRunSweep.addEventListener("click", runFastSweep);
  btnClearLog.addEventListener("click", () => { eventLog.innerHTML = ""; });
  btnTheme.addEventListener("click", () => {
    document.body.classList.toggle("dark");
    drawTopology(); drawTimeline(); drawChart();
  });

  btnSendOne.addEventListener("click", () => {
    const st = state.stations[0];
    if (st && st.status === "idle") {
      st.queuedAt = state.simT;
      attemptStart(st, state.simT, getPhysics(), true);
      addLog("Manual transmission triggered from PC 1.", "log-info");
    }
  });

  btnForceCollision.addEventListener("click", () => {
    const phys = getPhysics();
    const s1 = state.stations[0];
    const s2 = state.stations[state.stations.length - 1];
    if (s1 && s2) {
      s1.queuedAt = state.simT;
      s2.queuedAt = state.simT;
      startTransmission(s1, state.simT, phys);
      startTransmission(s2, state.simT, phys);
      addLog(`Manual simultaneous transmission triggered on PC 1 and PC ${s2.id + 1}!`, "log-warn");
    }
  });

  let lastTs = performance.now();
  function loop(now) {
    const rawDt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    if (state.running) {
      const simStep = rawDt * 1.2 * state.speed;
      const subSteps = 4;
      for (let k = 0; k < subSteps; k++) {
        stepSimulation(simStep / subSteps);
      }
      updateKPIs();
    }
    drawTopology();
    drawTimeline();
    drawChart();
    requestAnimationFrame(loop);
  }

  elProtoDesc.textContent = PROTO_INFO[state.protocol];
  resetSimulation();
  runFastSweep();
  requestAnimationFrame(loop);
})();
