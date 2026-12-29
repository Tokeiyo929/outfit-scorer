import { json } from "./http.js";

// 复用知序的机主白名单和短信服务，独立的对象名称隔离两个应用的验证码、限流和会话。
function login(env) {
  return env.LOGIN.get(env.LOGIN.idFromName("outfit-scorer:owner:v1"));
}

export async function authenticate(request, env, path) {
  const sms = path === "/api/auth/send" || path === "/api/auth/verify";
  const logout = path === "/api/auth/logout";
  if ((sms || logout) && request.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!env.LOGIN) return json({ error: "登录服务暂不可用" }, 503);

  if (sms) {
    if (!request.headers.get("Content-Type")?.startsWith("application/json") ||
        Number(request.headers.get("Content-Length")) > 512) {
      return json({ error: "登录请求格式有误" }, 400);
    }
    // 只允许这两个固定路径。OwnerLogin 负责限制流式请求大小及校验号码、次数和有效期。
    const result = await login(env).fetch("https://owner" + path.slice(4), {
      method: "POST", body: request.body, headers: { "Content-Type": "application/json" },
    });
    if (result.status === 429) {
      const { retryAfter } = await result.json();
      const seconds = Math.max(1, Number(retryAfter) || 60);
      return json({ error: seconds > 60 ? "今日验证码次数已用完，请稍后再试" : "请在 " + seconds + " 秒后重试" }, 429);
    }
    if (!result.ok) return result.status === 401
      ? json({ error: "手机号或验证码有误，或验证码已过期" }, 401)
      : json({ error: "短信登录暂不可用，请稍后再试" }, 503);
    if (path.endsWith("/send")) return json({ ok: true });
    const { token } = await result.json();
    if (!/^[0-9a-f]{64}$/.test(token || "")) return json({ error: "登录未成功" }, 503);
    return json({ ok: true, token });
  }

  const authorization = request.headers.get("Authorization") || "";
  const invalid = () => json({ error: "请重新登录" }, 401);
  if (!/^Bearer [0-9a-f]{64}$/.test(authorization)) return invalid();
  const res = await login(env).fetch(logout ? "https://owner/auth/logout" : "https://owner/session", {
    method: logout ? "POST" : "GET", headers: { Authorization: authorization },
  });
  if (!res.ok) return res.status === 401 ? invalid() : json({ error: "登录服务暂不可用" }, 503);
  if (logout || path === "/api/auth/session") return json({ ok: true });
  return null;
}
