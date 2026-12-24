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

// One-minute candle state
let candleDirection = null;
let currentCandleEpoch = null;
let currentCandleOpen = null;

// Trade-cycle state
let entryDue = false;
let tradeRequestPending = false;
let activeTrade = null;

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

// Connect to Deriv
async function connect() {
  if (connected || ws !== null) return;

  const account = selectedAccount();

  if (!account) {
    $("accountStatus").textContent = "Select an account first.";
    return;
  }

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

      sendRequest({
        balance: 1,
        subscribe: 1
      });

      subscribeMarketData();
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

      tradeRequestPending = false;
      entryDue = false;
      activeTrade = null;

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

function sendRequest(request) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Deriv WebSocket is not connected.");
  }

  ws.send(JSON.stringify(request));
}

// Subscribe to live ticks and request the current one-minute candle.
function subscribeMarketData() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  const symbol = $("volatility").value;

  // Request the latest one-minute candle.
  sendRequest({
    ticks_history: symbol,
    end: "latest",
    count: 1,
    style: "candles",
    granularity: 60
  });

  // Subscribe to live ticks.
  sendRequest({
    ticks: symbol,
    subscribe: 1
  });
}

// Process incoming Deriv messages.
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

  if (data.msg_type === "candles") {
    if (data.candles && data.candles.length) {
      updateCandle(data.candles[data.candles.length - 1]);
    }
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

// Handle Deriv request errors.
function handleRequestError(data) {
  const reqId = data.req_id;
  const message = data.error.message || "Unknown Deriv error";

  const failedProposal = pendingProposals.get(reqId);
  const failedBuy = pendingBuys.get(reqId);

  if (pendingProposals.has(reqId)) {
    pendingProposals.delete(reqId);
    tradeRequestPending = false;
  }

  if (pendingBuys.has(reqId)) {
    pendingBuys.delete(reqId);
    tradeRequestPending = false;
  }

  if (monitorRequests.has(reqId)) {
    monitorRequests.delete(reqId);
  }

  if (failedProposal || failedBuy) {
    if (running) {
      entryDue = true;
    }
  }

  setStatus("Deriv error: " + message);
  addHistory("Request failed: " + message, "#ef4444");

  console.error("Deriv API error:", data.error);
}

// Process a candle received from Deriv history.
function updateCandle(candle) {
  if (!candle) return;

  const open = Number(candle.open);
  const close = Number(candle.close);
  const epoch = Number(candle.epoch);

  if (
    !Number.isFinite(open) ||
    !Number.isFinite(close) ||
    !Number.isFinite(epoch)
  ) {
    return;
  }

  const minute = Math.floor(epoch / 60) * 60;

  // Do not replace a newer candle with older history.
  if (
    currentCandleEpoch !== null &&
    minute < currentCandleEpoch
  ) {
    return;
  }

  currentCandleEpoch = minute;
  currentCandleOpen = open;

  setCandleDirection(close);
}

// Determine green or red from the candle opening price.
function setCandleDirection(price) {
  if (currentCandleOpen === null) return;

  if (price > currentCandleOpen) {
    candleDirection = "CALL";

    $("candleDirection").textContent = "GREEN — RISE";
    $("candleDirection").style.color = "#22c55e";

  } else if (price < currentCandleOpen) {
    candleDirection = "PUT";

    $("candleDirection").textContent = "RED — FALL";
    $("candleDirection").style.color = "#ef4444";

  } else {
    candleDirection = null;

    $("candleDirection").textContent = "NEUTRAL";
    $("candleDirection").style.color = "#facc15";
  }
}

// Calculate the candle colour from every live tick.
function updateCandleFromTick(tick) {
  const epoch = Number(tick.epoch);
  const price = Number(tick.quote);

  if (!Number.isFinite(epoch) || !Number.isFinite(price)) return;

  const minute = Math.floor(epoch / 60) * 60;

  // Start a new candle when the minute changes.
  if (
    currentCandleEpoch === null ||
    minute > currentCandleEpoch
  ) {
    currentCandleEpoch = minute;
    currentCandleOpen = price;
    candleDirection = null;

    $("candleDirection").textContent = "NEUTRAL";
    $("candleDirection").style.color = "#facc15";
  }

  // Ignore ticks belonging to an older minute.
  if (minute < currentCandleEpoch) return;

  setCandleDirection(price);
}

// Handle every incoming market tick.
function handleTick(tick) {
  currentTick = Number(tick.quote);

  if (!Number.isFinite(currentTick)) return;

  // Update candle direction before considering a trade.
  updateCandleFromTick(tick);

  $("tick").textContent = currentTick;

  if (previousTick === null) {
    previousTick = currentTick;
    $("prevTick").textContent = currentTick;

    if (running && entryDue) {
      attemptEntry();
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

  previousTick = currentTick;

  if (!running) return;

  // Compare the next tick with the recorded entry quote.
  if (activeTrade) {
    evaluateTrade(currentTick);
    return;
  }

  // Place the next trade when it is due.
  if (entryDue && !tradeRequestPending) {
    attemptEntry();
  }
}

// Compare the next tick with the stored entry quote.
function evaluateTrade(nextTick) {
  if (!activeTrade || !running) return;

  const entryPrice = activeTrade.entryPrice;
  const direction = activeTrade.direction;

  let predictedWin = false;

  if (direction === "CALL" && nextTick > entryPrice) {
    predictedWin = true;
  }

  if (direction === "PUT" && nextTick < entryPrice) {
    predictedWin = true;
  }

  const movement =
    nextTick > entryPrice ? "UP" :
    nextTick < entryPrice ? "DOWN" : "UNCHANGED";

  const tradeDirection =
    direction === "CALL" ? "RISE" : "FALL";

  addHistory(
    `${tradeDirection} comparison: ${entryPrice} → ${nextTick} (${movement})`,
    predictedWin ? "#22c55e" : "#ef4444"
  );

  activeTrade = null;

  if (predictedWin) {
    stopAfterPredictedWin();
    return;
  }

  // Predicted loss: increase the stake.
  const multiplier = Number($("martingale").value);

  currentStake = Number(
    (currentStake * multiplier).toFixed(2)
  );

  martingaleLevel++;

  updateDisplay();

  entryDue = true;

  setStatus(
    `Predicted loss. Next stake: ${currentStake.toFixed(2)}`,
    "#facc15"
  );
}

// Stop after a predicted win.
function stopAfterPredictedWin() {
  running = false;
  runGeneration++;

  entryDue = false;
  activeTrade = null;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  updateDisplay();

  $("movement").textContent = "Win — stopped";

  setStatus(
    "Predicted win. Bot stopped. Press Run to restart.",
    "#22c55e"
  );

  addHistory(
    "Predicted win. Stake reset. Waiting for manual Run.",
    "#22c55e"
  );
}

// Request a trade using the latest candle direction.
function attemptEntry() {
  if (!running || !connected || tradeRequestPending) return;

  if (!candleDirection) {
    setStatus("Waiting for green or red candle direction.", "#facc15");
    return;
  }

  const account = selectedAccount();

  if (
    !account ||
    !String(account.account_type).toLowerCase().includes("demo")
  ) {
    running = false;
    setStatus("Select your Demo account first.");
    return;
  }

  const stake = Number(currentStake.toFixed(2));
  const direction = candleDirection;
  const generation = runGeneration;
  const requestId = nextRequestId++;

  if (!Number.isFinite(stake) || stake <= 0) {
    setStatus("Invalid stake amount.");
    return;
  }

  tradeRequestPending = true;
  entryDue = false;

  pendingProposals.set(requestId, {
    stake,
    direction,
    generation,
    requestedAtTick: currentTick
  });

  try {
    sendRequest({
      proposal: 1,
      amount: stake,
      basis: "stake",
      contract_type: direction,
      currency: account.currency,
      duration: 1,
      duration_unit: "t",
      underlying_symbol: $("volatility").value,
      req_id: requestId
    });

    addHistory(
      `Requesting ${direction === "CALL" ? "RISE" : "FALL"} — Stake: ${stake.toFixed(2)}`,
      "#60a5fa"
    );

    setStatus(
      `Requesting ${direction === "CALL" ? "Rise" : "Fall"} trade...`,
      "#60a5fa"
    );

  } catch (error) {
    pendingProposals.delete(requestId);
    tradeRequestPending = false;
    entryDue = true;

    setStatus(error.message);
  }
}

// Handle proposal response.
function handleProposal(data) {
  const proposal = data.proposal;
  const request = pendingProposals.get(data.req_id);

  if (!request) return;

  pendingProposals.delete(data.req_id);

  if (!running || request.generation !== runGeneration) {
    tradeRequestPending = false;
    return;
  }

  if (!proposal || !proposal.id) {
    tradeRequestPending = false;
    entryDue = true;
    setStatus("Deriv returned an invalid proposal.");
    return;
  }

  const buyRequestId = nextRequestId++;

  pendingBuys.set(buyRequestId, request);

  try {
    sendRequest({
      buy: proposal.id,
      price: Number(proposal.ask_price),
      req_id: buyRequestId
    });

  } catch (error) {
    pendingBuys.delete(buyRequestId);
    tradeRequestPending = false;
    entryDue = true;

    setStatus(error.message);
  }
}

// Handle successful purchase.
function handleBuy(data) {
  const request = pendingBuys.get(data.req_id);
  pendingBuys.delete(data.req_id);

  tradeRequestPending = false;

  if (!data.buy) {
    if (running) entryDue = true;
    return;
  }

  const contractId = data.buy.contract_id;

  if (!contractId) {
    if (running) entryDue = true;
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

  // Start the local comparison cycle for this run.
  if (running && request && request.generation === runGeneration) {
    activeTrade = {
      contractId,
      direction: request.direction,
      entryPrice: currentTick
    };

    setStatus(
      `${request.direction === "CALL" ? "Rise" : "Fall"} purchased. Watching next tick.`,
      "#22c55e"
    );
  }

  watchContract(contractId);
}

// Monitor actual Deriv contract results.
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

// Update actual results and statistics.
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
    } else if (profit < 0) {
      losses++;
    }

    updateStatistics();

    const resultText =
      profit > 0 ? "WON" :
      profit < 0 ? "LOST" : "BREAKEVEN";

    addHistory(
      `Actual contract ${contractId}: ${resultText} — Profit: ${profit.toFixed(2)}`,
      profit > 0 ? "#22c55e" :
      profit < 0 ? "#ef4444" : "#facc15"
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

    // Stop if the accumulated actual profit reaches the target.
    const target = Number($("takeProfit").value);

    if (
      running &&
      Number.isFinite(target) &&
      target > 0 &&
      totalProfit >= target
    ) {
      stopAtTakeProfit();
    }
  }
}

// Take-profit stop.
function stopAtTakeProfit() {
  running = false;
  runGeneration++;

  entryDue = false;
  activeTrade = null;

  currentStake = Number($("stake").value);
  martingaleLevel = 0;

  updateDisplay();

  setStatus(
    "Take-profit target reached. Waiting for manual Run.",
    "#22c55e"
  );

  addHistory(
    "Take-profit reached. Bot stopped and stake reset.",
    "#22c55e"
  );
}

// Start bot manually.
function runBot() {
  if (!connected || running) return;

  if (tradeRequestPending || activeTrade) {
    setStatus("A previous trade is still being processed.");
    return;
  }

  const account = selectedAccount();

  if (
    !account ||
    !String(account.account_type).toLowerCase().includes("demo")
  ) {
    setStatus("Select your Demo account first.");
    return;
  }

  const stake = Number($("stake").value);
  const multiplier = Number($("martingale").value);
  const target = Number($("takeProfit").value);

  if (!Number.isFinite(stake) || stake < 0.35) {
    setStatus("Initial stake must be at least 0.35.");
    return;
  }

  if (!Number.isFinite(multiplier) || multiplier < 1) {
    setStatus("Enter a valid martingale multiplier.");
    return;
  }

  if (!Number.isFinite(target) || target <= 0) {
    setStatus("Enter a valid take-profit target.");
    return;
  }

  runGeneration++;
  running = true;

  currentStake = stake;
  martingaleLevel = 0;

  activeTrade = null;
  entryDue = true;

  updateDisplay();

  $("movement").textContent = "Waiting for entry tick...";

  setStatus(
    "Bot running — waiting for candle direction and next tick.",
    "#22c55e"
  );

  addHistory(
    `Bot started. Take profit: ${target.toFixed(2)}.`,
    "#22c55e"
  );

  // If market data has already arrived, don't wait for another tick.
  if (currentTick !== null && candleDirection !== null) {
    attemptEntry();
  }
}

// Manual stop.
function stopBot() {
  running = false;
  runGeneration++;

  entryDue = false;
  activeTrade = null;

  setStatus("Bot stopped manually.", "#facc15");

  $("movement").textContent = "Stopped manually";

  addHistory("Bot stopped manually.", "#facc15");
}

// Reset bot statistics and display.
function resetBot() {
  running = false;
  runGeneration++;

  entryDue = false;
  activeTrade = null;

  tradeRequestPending = false;
  pendingProposals.clear();
  pendingBuys.clear();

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

  $("candleDirection").textContent = "Waiting";
  $("candleDirection").style.color = "#ffffff";

  candleDirection = null;
  currentCandleEpoch = null;
  currentCandleOpen = null;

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

// Change volatility index.
$("volatility").addEventListener("change", () => {
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;

  running = false;
  runGeneration++;

  entryDue = false;
  activeTrade = null;
  tradeRequestPending = false;

  pendingProposals.clear();
  pendingBuys.clear();

  if (tickSubscriptionId) {
    sendRequest({ forget: tickSubscriptionId });
    tickSubscriptionId = null;
  }

  previousTick = null;
  currentTick = null;

  candleDirection = null;
  currentCandleEpoch = null;
  currentCandleOpen = null;

  $("tick").textContent = "0";
  $("prevTick").textContent = "0";
  $("movement").textContent = "Waiting";

  $("candleDirection").textContent = "Waiting";
  $("candleDirection").style.color = "#ffffff";

  subscribeMarketData();

  setStatus(
    "Index changed. Waiting for market data. Press Run when ready.",
    "#facc15"
  );
});

// Initial setup
updateDisplay();
updateStatistics();
loadAccounts();
