
exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return {
      statusCode: 405,
      body: JSON.stringify({ error: "Method not allowed" })
    };
  }

  const token = process.env.DERIV_PAT;
  const appId = process.env.DERIV_APP_ID;

  if (!token || !appId) {
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: "Missing Deriv environment variables"
      })
    };
  }

  try {
    const response = await fetch(
      "https://api.derivws.com/trading/v1/options/accounts",
      {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Deriv-App-ID": appId
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      return {
        statusCode: response.status,
        body: JSON.stringify({
          error:
            result.errors?.[0]?.message ||
            "Deriv account request failed"
        })
      };
    }

    const accounts = Array.isArray(result.data)
      ? result.data
      : result.data ? [result.data] : [];

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accounts: accounts.map(account => ({
          account_id: account.account_id,
          account_type: account.account_type,
          balance: account.balance,
          currency: account.currency,
          status: account.status
        }))
      })
    };

  } catch (error) {
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: "Could not connect to Deriv"
      })
    };
  }
};
