
const ACCOUNTS_URL = "/.netlify/functions/account";
const OTP_URL = "/.netlify/functions/otp";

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

  if (!account) return;

  $("accountType").textContent = account.account_type;
  $("accountId").textContent = account.account_id;

  const balance =
    `${Number(account.balance).toFixed(2)} ${account.currency || ""}`;

  $("accountBalance").textContent = balance;
  $("balance").textContent = balance;
}

async function loadAccounts() {
  $("accountStatus").textContent = "Loading accounts...";
  $("refreshAccountsBtn").disabled = true;

  try {
    const response = await fetch(ACCOUNTS_URL);
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Could not load accounts");
    }

    accounts = result.accounts || [];

    if (!accounts.length) {
      throw new Error("No accounts found");
    }

    const selector = $("accountSelect");
    selector.innerHTML = "";

    accounts.forEach(account => {
      const option = document.createElement("option");

      option.value = account.account_id;
      option.textContent =
        `${account.account_type} — ${Number(account.balance).toFixed(2)} ${account.currency || ""}`;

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
  } finally {
    $("refreshAccountsBtn").disabled = false;
  }
}

async function connect() {
  if (connected || !wsIsIdle()) return;

  const account = selectedAccount();

  if (!account) {
    $("accountStatus").textContent = "Select an account first.";
    return;
  }

  // Demo-only connection during testing.
  if (!String(account.account_type).toLowerCase().includes("demo")) {
    $("accountStatus").textContent =
      "Please select your Demo account for testing.";
    return;
  }

  $("connectBtn").disabled = true;
  setStatus("Authenticating Demo account...", "#facc15");

  try {
    const response = await fetch(OTP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        account_id: account.account_id
      })
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Authentication failed");
    }

    if (!result.url) {
      throw new Error("Deriv did not return a WebSocket URL.");
    }

    setStatus("Connecting to Demo account...", "#facc15");

    ws = new WebSocket(result.url);

    ws.onopen = () => {
      connected = true;
      subscriptionId = null;

      setStatus("Demo Account Connected", "#22c55e");

      $("connectBtn").disabled = true;
      $("runBtn").disabled = false;
      $("stopBtn").disabled = false;

      // Subscribe to the selected account's balance.
      ws.send(JSON.stringify({
        balance: 1,
        subscribe: 1
      }));

      subscribeTicks();
    };

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);

      if (data.error) {
        setStatus(data.error.message);
        return;
      }

      if (data.msg_type === "balance") {
        const balance = data.balance;

        $("accountBalance").textContent =
          `${Number(balance.balance).toFixed(2)} ${balance.currency}`;

        $("balance").textContent =
          `${Number(balance.balance).toFixed(2)} ${balance.currency}`;
      }

      if (data.msg_type === "tick") {
        if (data.subscription) {
          subscriptionId = data.subscription.id;
        }

        handleTick(data.tick);
      }
    };

    ws.onerror = () => {
      setStatus("WebSocket connection error");
    };

    ws.onclose = () => {
      connected = false;
      running = false;
      subscriptionId = null;
      ws = null;

      setStatus("Disconnected");

      $("connectBtn").disabled = false;
      $("runBtn").disabled = true;
      $("stopBtn").disabled = true;
    };

  } catch (error) {
    setStatus(error.message);
    $("connectBtn").disabled = false;
  }
}

function wsIsIdle() {
  return ws === null;
}

function subscribeTicks() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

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

$("accountSelect").addEventListener("change", () => {
  displaySelectedAccount();

  if (connected && ws) {
    running = false;
    ws.close();
    $("accountStatus").textContent =
      "Account changed. Connect again to use the selected account.";
  }
});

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
