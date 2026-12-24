
const ACCOUNTS_URL = "/.netlify/functions/account";
const OTP_URL = "/.netlify/functions/otp";

// Connection and bot state
let ws = null;
let connected = false;
let running = false;
let previousTick = null;
let currentTick = null;
let currentStake = 0.35;
let martingaleLevel = 0;
let accounts = [];

let tickSubscriptionId = null;
let balanceSubscriptionId = null;

let nextRequestId = 1;
let runGeneration = 0;

const pendingProposals = new Map();
const pendingBuys = new Map();
const monitorRequests = new Map();
const openContracts = new Map();

// Statistics
let totalTrades = 0;
let wins = 0;
let losses = 0;
let totalProfit = 0;

const $ = (id) => document.getElementById(id);

function setStatus(message, color = "#ff6464") {
  $("status").textContent = message;
  $("status").style.color = color;
}

function updateDisplay() {
  $("currentStake").textContent = currentStake.toFixed(2);
  $("level").textContent = martingaleLevel;
}

function updateStatistics() {
  $("totalTrades").textContent = totalTrades;
  $("wins").textContent = wins;
  $("losses").textContent = losses;

  $("profit").textContent = totalProfit.toFixed(2);
  $("profit").style.color =
    totalProfit >= 0 ? "#22c55e" : "#ef4444";
}

function addHistory(message, color = "#ffffff") {
  const history = $("history");
  if (!history) return;

  const item = document.createElement("div");

  item.textContent =
    `${new Date().toLocaleTimeString()} — ${message}`;

  item.style.color = color;
  item.style.padding = "5px 0";
  item.style.borderBottom = "1px solid #333";

  history.prepend(item);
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

function wsIsIdle() {
  return ws === null;
}

async function connect() {
  if (connected || !wsIsIdle()) return;

  const account = selectedAccount();

  if (!account) {
    $("accountStatus").textContent = "Select an account first.";
    return;
  }

  // Real accounts are disabled during testing.
  if (!String(account.account_type).toLowerCase().includes("demo")) {
    $("accountStatus").textContent =
      "Real accounts are disabled. Select Demo for testing.";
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
      tickSubscriptionId = null;
      balanceSubscriptionId = null;

      setStatus("Demo Account Connected", "#22c55e");

      $("connectBtn").disabled = true;
      $("runBtn").disabled = false;
      $("stopBtn").disabled = false;

      ws.send(JSON.stringify({
        balance: 1,
        subscribe: 1
      }));

      subscribeTicks();
    };

    ws.onmessage = (event) => {
      let data;

      try {
        data = JSON.parse(event.data);
      } catch (error) {
        console.error("Invalid WebSocket message:", event.data);
        return;
      }

      handleMessage(data);
    };

    ws.onerror = () => {
      setStatus("WebSocket connection error");
    };

    ws.onclose = () => {
      connected = false;
      running = false;
      tickSubscriptionId = null;
      balanceSubscriptionId = null;
      ws = null;

      runGeneration++;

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

function subscribeTicks() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  ws.send(JSON.stringify({
    ticks: $("volatility").value,
    subscribe: 1
  }));
}

function sendRequest(request) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Deriv WebSocket is not connected.");
  }

  ws.send(JSON.stringify(request));
}

function handleMessage(data) {
  if (data.error) {
    handleRequestError(data);
    return;
  }

  if (data.msg_type === "balance") {
    const balance = data.balance;

    if (data.subscription) {
      balanceSubscriptionId = data.subscription.id;
    }

    $("accountBalance").textContent =
      `${Number(balance.balance).toFixed(2)} ${balance.currency}`;

    $("balance").textContent =
      `${Number(balance.balance).toFixed(2)} ${balance.currency}`;
  }

  if (data.msg_type === "tick") {
    if (data.subscription) {
      tickSubscriptionId = data.subscription.id;
    }

    handleTick(data.tick);
  }

  if (data.msg_type === "proposal") {
    handleProposal(data);
  }

  if (data.msg_type === "buy") {
    handleBuy(data);
  }

  if (data.msg_type === "proposal_open_contract") {
    handleContractUpdate(data);
  }
}

function handleRequestError(data) {
  const reqId = data.req_id;
  const message = data.error.message || "Unknown Deriv error";

  if (pendingProposals.has(reqId)) {
    pendingProposals.delete(reqId);
  }

  if (pendingBuys.has(reqId)) {
    pendingBuys.delete(reqId);
  }

  if (monitorRequests.has(reqId)) {
    monitorRequests.delete(reqId);
  }

  setStatus("Deriv error: " + message);
  addHistory("Request failed: " + message, "#ef4444");

  console.error("Deriv API error:", data.error);
}

function handleTick(tick) {
  currentTick = Number(tick.quote);

  $("tick").textContent = currentTick;

  if (previousTick === null) {
    previousTick = currentTick;
    $("prevTick").textContent = currentTick;

    // If Run was pressed before the first tick arrived,
    // use this first tick for the first trade.
    if (running) {
      requestTrade();
    }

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

  // Rise stops when the next tick is higher.
  // Fall stops when the next tick is lower.
  const favourable =
    (direction === "CALL" && movement > 0) ||
    (direction === "PUT" && movement < 0);

  if (favourable) {
    running = false;
    runGeneration++;

    currentStake = Number($("stake").value);
    martingaleLevel = 0;

    updateDisplay();

    $("movement").textContent +=
      " — STOPPED. Waiting for manual Run.";

    setStatus("Stopped after favourable movement.", "#facc15");
    addHistory("Bot stopped. Waiting for manual Run.", "#facc15");

    return;
  }

  // Against direction or unchanged:
  // submit another trade on this tick.
  requestTrade();
}

function requestTrade() {
  if (!running || !connected) return;

  const account = selectedAccount();

  if (!account) {
    setStatus("No selected account.");
    return;
  }

  if (!String(account.account_type).toLowerCase().includes("demo")) {
    running = false;
    setStatus("Real account trading is disabled.");
    return;
  }

  const stakeForThisTrade = currentStake;
  const requestId = nextRequestId++;

  const requestGeneration = runGeneration;

  const request = {
    proposal: 1,
    amount: Number(stakeForThisTrade.toFixed(2)),
    basis: "stake",
    contract_type: $("tradeType").value,
    currency: account.currency,
    duration: 1,
    duration_unit: "t",
    underlying_symbol: $("volatility").value,
    req_id: requestId
  };

  pendingProposals.set(requestId, {
    stake: stakeForThisTrade,
    generation: requestGeneration,
    tick: currentTick
  });

  try {
    sendRequest(request);

    addHistory(
      `Requesting ${request.contract_type} trade — Stake: ${stakeForThisTrade.toFixed(2)}`,
      "#60a5fa"
    );

    // Advance the martingale for the next eligible tick.
    const multiplier = Number($("martingale").value);

    currentStake *= multiplier;
    martingaleLevel++;

    updateDisplay();

  } catch (error) {
    pendingProposals.delete(requestId);
    setStatus(error.message);
    addHistory(error.message, "#ef4444");
  }
}

function handleProposal(data) {
  const proposal = data.proposal;
  const request = pendingProposals.get(data.req_id);

  if (!request) return;

  pendingProposals.delete(data.req_id);

  // Never buy a delayed proposal after the bot has stopped
  // or after a new manual Run has started.
  if (!running || request.generation !== runGeneration) {
    return;
  }

  if (!proposal || !proposal.id) {
    setStatus("Deriv returned an invalid proposal.");
    return;
  }

  const buyRequestId = nextRequestId++;

  pendingBuys.set(buyRequestId, {
    generation: request.generation,
    stake: request.stake,
    tick: request.tick
  });

  try {
    sendRequest({
      buy: proposal.id,
      price: Number(proposal.ask_price),
      req_id: buyRequestId
    });

  } catch (error) {
    pendingBuys.delete(buyRequestId);
    setStatus(error.message);
    addHistory(error.message, "#ef4444");
  }
}

function handleBuy(data) {
  const request = pendingBuys.get(data.req_id);
  pendingBuys.delete(data.req_id);

  if (!data.buy) return;

  const contractId = data.buy.contract_id;

  if (!contractId) {
    setStatus("Buy response did not contain a contract ID.");
    return;
  }

  totalTrades++;
  updateStatistics();

  openContracts.set(contractId, {
    settled: false,
    stake: request ? request.stake : Number(data.buy.buy_price || 0),
    subscriptionId: null
  });

  addHistory(
    `TRADE BOUGHT — Contract ${contractId} — Stake: ${Number(data.buy.buy_price).toFixed(2)}`,
    "#22c55e"
  );

  setStatus(
    `Trade purchased successfully. Contract ${contractId}`,
    "#22c55e"
  );

  watchContract(contractId);
}

function watchContract(contractId) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  const requestId = nextRequestId++;

  monitorRequests.set(requestId, contractId);

  try {
    sendRequest({
      proposal_open_contract: 1,
      contract_id: contractId,
      subscribe: 1,
      req_id: requestId
    });
  } catch (error) {
    monitorRequests.delete(requestId);
    setStatus("Could not monitor contract: " + error.message);
  }
}

function handleContractUpdate(data) {
  const contract = data.proposal_open_contract;

  if (!contract) return;

  const contractId = contract.contract_id;
  const savedContract = openContracts.get(contractId);

  if (!savedContract) return;

  if (data.subscription) {
    savedContract.subscriptionId = data.subscription.id;
  }

  if (contract.is_sold || contract.is_expired) {
    if (savedContract.settled) return;

    savedContract.settled = true;

    const profit = Number(contract.profit || 0);

    totalProfit += profit;

    if (profit > 0) {
      wins++;
    } else {
      losses++;
    }

    updateStatistics();

    const resultText =
      profit > 0 ? "WON" : "LOST";

    addHistory(
      `Contract ${contractId} ${resultText} — Profit: ${profit.toFixed(2)}`,
      profit > 0 ? "#22c55e" : "#ef4444"
    );

    setStatus(
      `Contract ${contractId} settled. ${resultText}`,
      profit > 0 ? "#22c55e" : "#facc15"
    );

    if (savedContract.subscriptionId) {
      try {
        sendRequest({
          forget: savedContract.subscriptionId
        });
      } catch (error) {
        console.error("Could not unsubscribe:", error);
      }
    }

    openContracts.delete(contractId);
  }
}

function runBot() {
  if (!connected || running) return;

  const account = selectedAccount();

  if (!account ||
      !String(account.account_type).toLowerCase().includes("demo")) {
    setStatus("Select your Demo account first.");
    return;
  }

  runGeneration++;
  running = true;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  updateDisplay();

  $("movement").textContent = "Waiting for next tick...";
  setStatus("Bot running — waiting for next tick.", "#22c55e");

  addHistory("Bot started. Waiting for next tick.", "#22c55e");
}

function stopBot() {
  running = false;
  runGeneration++;

  $("movement").textContent = "Stopped manually";
  setStatus("Bot stopped manually.", "#facc15");

  addHistory("Bot stopped manually.", "#facc15");
}

function resetBot() {
  running = false;
  runGeneration++;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  previousTick = null;
  currentTick = null;

  totalTrades = 0;
  wins = 0;
  losses = 0;
  totalProfit = 0;

  $("tick").textContent = "0";
  $("prevTick").textContent = "0";
  $("movement").textContent = "Waiting";

  if ($("history")) {
    $("history").innerHTML = "";
  }

  updateDisplay();
  updateStatistics();

  setStatus("Bot reset. Ready for manual Run.", "#facc15");
}

// UI event listeners
$("connectBtn").addEventListener("click", connect);
$("runBtn").addEventListener("click", runBot);
$("stopBtn").addEventListener("click", stopBot);
$("resetBtn").addEventListener("click", resetBot);

$("refreshAccountsBtn").addEventListener("click", loadAccounts);

$("accountSelect").addEventListener("change", () => {
  displaySelectedAccount();

  if (connected && ws) {
    running = false;
    runGeneration++;
    ws.close();

    $("accountStatus").textContent =
      "Account changed. Connect again to use the selected account.";
  }
});

$("volatility").addEventListener("change", () => {
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;

  if (tickSubscriptionId) {
    sendRequest({
      forget: tickSubscriptionId
    });

    tickSubscriptionId = null;
  }

  previousTick = null;
  subscribeTicks();
});

// Initial setup
updateDisplay();
updateStatistics();
loadAccounts();
