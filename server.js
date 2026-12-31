
require("dotenv").config();

const http = require("node:http");
const crypto = require("node:crypto");

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const ADMIN_USER_ID =
  process.env.TELEGRAM_ADMIN_USER_ID || CHAT_ID;

const applications = new Map();

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json"
  });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let body = "";

  for await (const chunk of req) {
    body += chunk;

    if (body.length > 10000) {
      throw new Error("Request too large");
    }
  }

  return JSON.parse(body);
}

async function telegramRequest(method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data)
    }
  );

const result = await response.json();

if (!response.ok || !result.ok) {
  throw new Error(
    result.description || "Telegram request failed"
  );
}

return result;
}

const server = http.createServer(async (req, res) => {

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, "http://localhost:3000");

  // STAGE 1: RECEIVE APPLICATION

  if (
    req.method === "POST" &&
    url.pathname === "/api/applications"
  ) {
    try {
      const data = await readBody(req);

      const customerName =
        String(data.customerName || "").trim();

      const phone = String(data.phone || "").trim();
      const whatsapp = String(data.whatsapp || "").trim();
      const reference = String(data.reference || "").trim();
      const amount = Number(data.amount);

      if (
        !customerName ||
        !phone ||
        !whatsapp ||
        !reference ||
        !Number.isFinite(amount) ||
        amount <= 0
      ) {
        return sendJson(res, 400, {
          error: "Please complete all application fields."
        });
      }

      const id = crypto.randomUUID();

      applications.set(id, {
        id,
        customerName,
        phone,
        whatsapp,
        amount,
        reference,
        status: "pending",
        attempt: 0
      });

      const message =
`ECO CASH - CLASS DEMONSTRATION

Name: ${customerName}
Phone: ${phone}
WhatsApp: ${whatsapp}
Amount: KSh ${amount}
Class reference: ${reference}

Application awaiting your decision.`;

      await telegramRequest("sendMessage", {
        chat_id: CHAT_ID,
        text: message,
        reply_markup: {
          inline_keyboard: [[
            {
              text: "APPROVE",
              callback_data: `approve:${id}`
            },
            {
              text: "REJECT",
              callback_data: `reject:${id}`
            }
          ]]
        }
      });

      return sendJson(res, 200, {
        success: true,
        applicationId: id,
        reference
      });

    } catch (error) {
      console.error(error.message);

      return sendJson(res, 500, {
        error: "Could not submit application."
      });
    }
  }

  // CHECK APPLICATION STATUS

  const statusMatch =
    url.pathname.match(
      /^\/api\/applications\/([^/]+)\/status$/
    );

  if (req.method === "GET" && statusMatch) {
    const application =
      applications.get(statusMatch[1]);

    if (!application) {
      return sendJson(res, 404, {
        error: "Application not found."
      });
    }

    return sendJson(res, 200, {
      status: application.status,
      reference: application.reference
    });
  }

  // STUDENT SUBMITS SIX-DIGIT CLASS CODE

  if (
    req.method === "POST" &&
    url.pathname === "/api/access-code"
  ) {
    try {
      const data = await readBody(req);

      const id = String(data.applicationId || "");
      const code = String(data.code || "");

      const application = applications.get(id);

      if (!application) {
        return sendJson(res, 404, {
          error: "Application not found."
        });
      }

      if (
        application.status !== "approved" &&
        application.status !== "incorrect"
      ) {
        return sendJson(res, 403, {
          error: "Your application is not ready for code entry."
        });
      }

      if (!/^[1-9]{6}$/.test(code)) {
        return sendJson(res, 400, {
          error: "Enter six digits, each between 1 and 9."
        });
      }

      application.attempt += 1;
      const attempt = application.attempt;

      application.status = "code_pending";

      try {
        await telegramRequest("sendMessage", {
          chat_id: CHAT_ID,
          text:
`ECO CASH - CLASS CODE REVIEW

Student: ${application.customerName}
Class reference: ${application.reference}

Code entered: ${code}
Attempt: ${attempt}

Please compare this code with the one you assigned to this student.

Choose your decision below.`,
          reply_markup: {
            inline_keyboard: [[
              {
                text: "CONFIRM SUCCESS",
                callback_data: `success:${id}:${attempt}`
              },
              {
                text: "INCORRECT CODE",
                callback_data: `incorrect:${id}:${attempt}`
              }
            ]]
          }
        });
      } catch (error) {
        application.status = "approved";
        throw error;
      }

      return sendJson(res, 200, {
        success: true,
        message: "Code sent for administrator review."
      });

    } catch (error) {
      console.error(error.message);

      return sendJson(res, 500, {
        error: "Could not send code for review."
      });
    }
  }
  // SERVE FRONTEND
  if (
    req.method === "GET" &&
    (url.pathname === "/" || url.pathname === "/index.html")
  ) {
    try {
      const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(html);
    } catch (e) {
      return sendJson(res, 500, { error: "index.html not found." });
    }
  }

  return sendJson(res, 404, {
    error: "Page not found."
  });

});


// TELEGRAM APPROVAL AND CODE REVIEW

async function pollTelegram() {

  if (!BOT_TOKEN || !CHAT_ID) {
    console.error("Telegram settings are missing.");
    return;
  }

  let offset = 0;

  while (true) {
    try {
      const result = await telegramRequest("getUpdates", {
        offset,
        timeout: 20,
        allowed_updates: ["callback_query"]
      });

      for (const update of result.result) {

        offset = update.update_id + 1;

        const callback = update.callback_query;

        if (!callback) continue;

        if (
          String(callback.from.id) !==
          String(ADMIN_USER_ID)
        ) {
          await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: "You are not authorised."
          });
          continue;
        }

        const parts = String(callback.data || "").split(":");

        const action = parts[0];
        const id = parts[1];
        const attempt = Number(parts[2]);

        const application = applications.get(id);

        if (!application) {
          await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: "Application not found."
          });
          continue;
        }

        // APPLICATION APPROVAL

        if (
          (action === "approve" || action === "reject") &&
          application.status === "pending"
        ) {
          application.status =
            action === "approve" ? "approved" : "rejected";

          await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: action === "approve"
              ? "Application approved."
              : "Application rejected."
          });

          await telegramRequest("editMessageText", {
            chat_id: callback.message.chat.id,
            message_id: callback.message.message_id,
            text:
              `ECO CASH CLASS DEMONSTRATION\n\n` +
              `Reference: ${application.reference}\n` +
              `Decision: ${application.status.toUpperCase()}`
          });

          continue;
        }

        // CODE REVIEW

        if (
          attempt !== application.attempt ||
          application.status !== "code_pending"
        ) {
          await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: "This code attempt has already been handled."
          });
          continue;
        }

        if (action === "success") {
          application.status = "completed";
        } else if (action === "incorrect") {
          application.status = "incorrect";
        } else {
          continue;
        }

        await telegramRequest("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: action === "success"
            ? "Success confirmed."
            : "Incorrect code recorded."
        });

        await telegramRequest("editMessageText", {
          chat_id: callback.message.chat.id,
          message_id: callback.message.message_id,
          text:
            `ECO CASH CLASS CODE REVIEW\n\n` +
            `Reference: ${application.reference}\n` +
            `Decision: ${
              action === "success"
                ? "SUCCESS CONFIRMED"
                : "INCORRECT CODE"
            }`
        });
      }

    } catch (error) {
      console.error("Telegram polling:", error.message);

      await new Promise(resolve =>
        setTimeout(resolve, 3000)
      );
    }
  }
}

server.listen(process.env.PORT || 3000, () => {npm.cmd pkg set scripts.start="node server.js"
 console.log(`ECO CASH backend running on port ${process.env.PORT || 3000}`);
  pollTelegram();
});
