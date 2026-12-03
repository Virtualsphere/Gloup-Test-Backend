// Preload for the e2e smoke test: answers Razorpay API calls locally (no network, no real keys).
// node --require ./test/e2e/razorpay-stub.cjs app.js
const path = require("path");
const axiosPath = require.resolve("axios", { paths: [path.dirname(require.resolve("razorpay"))] });
const axios = require(axiosPath).default || require(axiosPath);

let n = 0;
axios.defaults.adapter = async (config) => {
  const url = String(config.url || "");
  const respond = (data) => ({ data, status: 200, statusText: "OK", headers: {}, config });
  if (config.method === "post" && /\/orders$/.test(url)) {
    const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data || {};
    n += 1;
    return respond({ id: `order_stub_${process.pid}_${n}`, amount: body.amount, currency: body.currency || "INR", status: "created" });
  }
  if (/\/orders\/[^/]+\/payments$/.test(url)) return respond({ items: [] });
  throw new Error(`razorpay-stub: unexpected call ${config.method} ${url}`);
};
