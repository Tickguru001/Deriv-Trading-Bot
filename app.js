
const PUBLIC_WS =
  "wss://api.derivws.com/trading/v1/options/ws/public";

let ws = null;
let connected = false;
let running = false;
let previousTick = null;
let currentTick = null;
let currentStake = 0.35;
let martingaleLevel = 0;
let subscriptionId = null;

const $ = (id) => document.getElementById(id);

function setStatus(message, color = "#ff6464") {
  $("status").textContent = message;
  $("status").style.color = color;
}

function updateDisplay() {
  $("currentStake").textContent = currentStake.toFixed(2);
  $("level").textContent = martingaleLevel;
}

function connect() {
  if (connected) return;

  setStatus("Connecting...", "#facc15");

  ws = new WebSocket(PUBLIC_WS);

  ws.onopen = () => {
    connected = true;

    setStatus("Connected", "#22c55e");

    $("connectBtn").disabled = true;
    $("runBtn").disabled = false;
    $("stopBtn").disabled = false;

    subscribeTicks();
  };

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.error) {
      setStatus(data.error.message);
      return;
    }

    if (data.msg_type === "tick") {
      handleTick(data.tick);
    }
  };

  ws.onerror = () => {
    setStatus("Connection error");
  };

  ws.onclose = () => {
    connected = false;
    running = false;

    setStatus("Disconnected");

    $("connectBtn").disabled = false;
    $("runBtn").disabled = true;
    $("stopBtn").disabled = true;
  };
}

function subscribeTicks() {
  const symbol = $("volatility").value;

  ws.send(JSON.stringify({
    ticks: symbol,
    subscribe: 1
  }));
}

function handleTick(tick) {
  currentTick = Number(tick.quote);

  $("tick").textContent = currentTick;
  $("balance").textContent = $("balance").textContent || "Waiting";

  if (previousTick === null) {
    previousTick = currentTick;
    $("prevTick").textContent = currentTick;
    return;
  }

  $("prevTick").textContent = previousTick;

  const movement = currentTick - previousTick;

  if (movement > 0) {
    $("movement").textContent = "UP";
    $("movement").style.color = "#22c55e";
  } else if (movement < 0) {
    $("movement").textContent = "DOWN";
    $("movement").style.color = "#ef4444";
  } else {
    $("movement").textContent = "UNCHANGED";
  }

  if (running) {
    evaluateMovement(movement);
  }

  previousTick = currentTick;
}

function evaluateMovement(movement) {
  const direction = $("tradeType").value;
  const multiplier = Number($("martingale").value);

  const againstDirection =
    (direction === "CALL" && movement < 0) ||
    (direction === "PUT" && movement > 0);

  const withDirection =
    (direction === "CALL" && movement > 0) ||
    (direction === "PUT" && movement < 0);

  if (againstDirection) {
    currentStake *= multiplier;
    martingaleLevel++;

    $("movement").textContent += " — AGAINST SELECTED DIRECTION";
    updateDisplay();

  } else if (withDirection) {
    running = false;

    currentStake = Number($("stake").value);
    martingaleLevel = 0;

    updateDisplay();

    $("movement").textContent += " — STOPPED, WAITING FOR RUN";

  }
}

function runBot() {
  if (!connected || running) return;

  running = true;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  updateDisplay();

  $("movement").textContent = "Monitoring...";
}

function stopBot() {
  running = false;
  $("movement").textContent = "Stopped manually";
}

function resetBot() {
  running = false;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  previousTick = null;
  currentTick = null;

  $("tick").textContent = "0";
  $("prevTick").textContent = "0";
  $("movement").textContent = "Waiting";

  updateDisplay();
}

$("connectBtn").addEventListener("click", connect);
$("runBtn").addEventListener("click", runBot);
$("stopBtn").addEventListener("click", stopBot);
$("resetBtn").addEventListener("click", resetBot);

$("volatility").addEventListener("change", () => {
  if (!connected) return;

  if (ws && ws.readyState === WebSocket.OPEN) {
    if (subscriptionId) {
      ws.send(JSON.stringify({
        forget: subscriptionId
      }));
    }

    previousTick = null;
    ws.send(JSON.stringify({
      ticks: $("volatility").value,
      subscribe: 1
    }));
  }
});

updateDisplay();
