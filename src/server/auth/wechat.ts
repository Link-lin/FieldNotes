import "server-only";
import type { OAuth2Config } from "next-auth/providers";

export type WeChatPlatform = "OfficialAccount" | "WebsiteApp";
export type WeChatProfile = { openid: string; unionid?: string; nickname?: string; headimgurl?: string };

export function wechatConfig(): { appId: string; secret: string; platform: WeChatPlatform } | null {
  const [appId, secret] = [process.env.AUTH_WECHAT_ID?.trim(), process.env.AUTH_WECHAT_SECRET?.trim()];
  if (!appId || !secret) return null;
  return {
    appId,
    secret,
    platform: process.env.AUTH_WECHAT_PLATFORM?.trim() === "WebsiteApp" ? "WebsiteApp" : "OfficialAccount",
  };
}

export const wechatEnabled = () => wechatConfig() !== null;
export const wechatOrigins = () => ({
  open: (process.env.WECHAT_OPEN_ORIGIN?.trim() || "https://open.weixin.qq.com").replace(/\/+$/, ""),
  api: (process.env.WECHAT_API_ORIGIN?.trim() || "https://api.weixin.qq.com").replace(/\/+$/, ""),
});

async function readWeChat(res: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = JSON.parse(await res.text());
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function weChatFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!url.pathname.endsWith("/sns/oauth2/access_token")) return fetch(input, init);
  const body = init?.body;
  const form = body instanceof URLSearchParams ? body : new URLSearchParams(typeof body === "string" ? body : "");
  url.searchParams.set("grant_type", "authorization_code");
  url.searchParams.set("code", form.get("code") ?? "");
  const data = await readWeChat(await fetch(url, { method: "GET", headers: { accept: "application/json" } }));
  if (typeof data.access_token !== "string" || data.errcode)
    return jsonRes(
      {
        error: "invalid_grant",
        error_description: typeof data.errmsg === "string" ? data.errmsg : "WeChat did not accept the sign-in",
      },
      400,
    );
  return jsonRes({ ...data, token_type: "bearer" });
}

export function wechatProvider(): OAuth2Config<WeChatProfile> {
  const config = wechatConfig();
  if (!config) throw new Error("WeChat sign-in is not configured.");
  const { open, api } = wechatOrigins();
  const site = config.platform === "WebsiteApp";
  return {
    id: "wechat",
    name: "WeChat",
    type: "oauth",
    checks: ["state"],
    clientId: config.appId,
    clientSecret: config.secret,
    authorization: {
      url: `${open}/connect/${site ? "qrconnect" : "oauth2/authorize"}#wechat_redirect`,
      params: { appid: config.appId, scope: site ? "snsapi_login" : "snsapi_userinfo" },
    },
    token: { url: `${api}/sns/oauth2/access_token`, params: { appid: config.appId, secret: config.secret } },
    userinfo: {
      url: `${api}/sns/userinfo`,
      async request({
        tokens,
        provider,
      }: {
        tokens: { access_token?: string; openid?: unknown };
        provider: { userinfo?: { url?: URL | string } };
      }) {
        const url = new URL(provider.userinfo!.url!);
        url.searchParams.set("access_token", String(tokens.access_token));
        url.searchParams.set("openid", String(tokens.openid));
        url.searchParams.set("lang", "zh_CN");
        const profile = await readWeChat(await fetch(url));
        if (profile.errcode || typeof profile.openid !== "string")
          throw new Error("WeChat did not return the user's profile");
        return profile as WeChatProfile;
      },
    },
    profile: (p) => ({ id: p.unionid ?? p.openid, name: p.nickname ?? null, email: null, image: null }),
  };
}
