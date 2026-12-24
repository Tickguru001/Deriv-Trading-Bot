
const PUBLIC_WS =
  "wss://api.derivws.com/trading/v1/options/ws/public";

const ACCOUNTS_URL = "/.netlify/functions/account";

let ws = null;
let connected = false;
let running = false;
let previousTick = null;
let currentTick = null;
let currentStake = 0.35;
let martingaleLevel = 0;
let subscriptionId = null;
let accounts = [];

const $ = (id) => document.getElementById(id);

function setStatus(message, color = "#ff6464") {
  $("status").textContent = message;
  $("status").style.color = color;
}

function updateDisplay() {
  $("currentStake").textContent = currentStake.toFixed(2);
  $("level").textContent = martingaleLevel;
}

function selectedAccount() {
  return accounts.find(
    account => account.account_id === $("accountSelect").value
  );
}

function displaySelectedAccount() {
  const account = selectedAccount();

  if (!account) {
    $("accountType").textContent = "Not selected";
    $("accountId").textContent = "Not available";
    $("accountBalance").textContent = "0.00";
    $("balance").textContent = "0.00";
    return;
  }

  $("accountType").textContent = account.account_type || "Unknown";
  $("accountId").textContent = account.account_id;
  $("accountBalance").textContent =
    `${Number(account.balance).toFixed(2)} ${account.currency || ""}`;

  $("balance").textContent =
    `${Number(account.balance).toFixed(2)} ${account.currency || ""}`;
}

async function loadAccounts() {
  $("accountStatus").textContent = "Loading Deriv accounts...";
  $("refreshAccountsBtn").disabled = true;

  try {
    const response = await fetch(ACCOUNTS_URL);
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Could not load accounts");
    }

    if (!Array.isArray(result.accounts) || result.accounts.length === 0) {
      throw new Error("No Deriv accounts were returned");
    }

    accounts = result.accounts;

    const selector = $("accountSelect");
    selector.innerHTML = "";

    accounts.forEach(account => {
      const option = document.createElement("option");
      option.value = account.account_id;

      const type = String(account.account_type || "Account").toUpperCase();
      const balance = Number(account.balance).toFixed(2);

      option.textContent =
        `${type} — ${balance} ${account.currency || ""}`;

      selector.appendChild(option);
    });

    const demo = accounts.find(account =>
      String(account.account_type).toLowerCase().includes("demo")
    );

    if (demo) {
      selector.value = demo.account_id;
    }

    displaySelectedAccount();
    $("accountStatus").textContent = "Accounts loaded successfully.";
  } catch (error) {
    $("accountStatus").textContent = error.message;
    $("accountSelect").innerHTML =
      '<option value="">Could not load accounts</option>';
  } finally {
    $("refreshAccountsBtn").disabled = false;
  }
}

function connect() {
  if (connected) return;

  if (!selectedAccount()) {
    $("accountStatus").textContent = "Select an account first.";
    return;
  }

  setStatus("Connecting to market...", "#facc15");

  ws = new WebSocket(PUBLIC_WS);

  ws.onopen = () => {
    connected = true;

    setStatus("Market Connected", "#22c55e");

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

    if (data.msg_type === "tick" && data.subscription) {
      subscriptionId = data.subscription.id;
    }
  };

  ws.onerror = () => {
    setStatus("Connection error");
  };

  ws.onclose = () => {
    connected = false;
    running = false;
    subscriptionId = null;

    setStatus("Disconnected");

    $("connectBtn").disabled = false;
    $("runBtn").disabled = true;
    $("stopBtn").disabled = true;
  };
}

function subscribeTicks() {
  ws.send(JSON.stringify({
    ticks: $("volatility").value,
    subscribe: 1
  }));
}

function handleTick(tick) {
  currentTick = Number(tick.quote);

  $("tick").textContent = currentTick;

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

$("refreshAccountsBtn").addEventListener("click", loadAccounts);

$("accountSelect").addEventListener("change", displaySelectedAccount);

$("volatility").addEventListener("change", () => {
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;

  if (subscriptionId) {
    ws.send(JSON.stringify({
      forget: subscriptionId
    }));
    subscriptionId = null;
  }

  previousTick = null;
  subscribeTicks();
});

updateDisplay();
loadAccounts();
