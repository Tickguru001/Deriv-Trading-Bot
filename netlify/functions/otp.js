
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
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
        error: "Missing Deriv credentials in Netlify"
      })
    };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const accountId = body.account_id;

    if (!accountId) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: "Account ID is required" })
      };
    }

    const response = await fetch(
      `https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
      {
        method: "POST",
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
          error: result.errors?.[0]?.message || "OTP request failed"
        })
      };
    }

    const url = result.data?.url;

    if (!url) {
      return {
        statusCode: 502,
        body: JSON.stringify({
          error: "Deriv did not return a WebSocket URL"
        })
      };
    }

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ url })
    };

  } catch (error) {
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: "Could not create authenticated connection"
      })
    };
  }
};
