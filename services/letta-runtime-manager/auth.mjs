import { createHmac, timingSafeEqual } from "node:crypto";
export function requestMac(key, method, path, timestamp, nonce, body) {
  return createHmac("sha256", key)
    .update(
      [method, path, timestamp, nonce, body].join(String.fromCharCode(10)),
    )
    .digest("hex");
}
export function createVerifier(key, now = () => Date.now()) {
  const used = new Map();
  return (headers, method, path, body) => {
    const timestamp = headers["x-studyc-timestamp"],
      nonce = headers["x-studyc-nonce"],
      auth = headers.authorization;
    if (
      typeof timestamp !== "string" ||
      !/^\d{10,13}$/.test(timestamp) ||
      typeof nonce !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(nonce) ||
      typeof auth !== "string" ||
      !/^StudyC-HMAC [a-f0-9]{64}$/.test(auth) ||
      Math.abs(now() - Number(timestamp)) > 30_000
    )
      return false;
    for (const [id, expires] of used) if (expires < now()) used.delete(id);
    if (used.has(nonce) || used.size >= 2000) return false;
    const expected = requestMac(key, method, path, timestamp, nonce, body),
      actual = auth.slice(12);
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
    )
      return false;
    used.set(nonce, now() + 60_000);
    return true;
  };
}

export function responseMac(key, nonce, status, body) {
  return createHmac("sha256", key)
    .update(
      ["response", nonce, String(status), body].join(String.fromCharCode(10)),
    )
    .digest("hex");
}
